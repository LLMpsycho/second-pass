// Provenance, the branch and commit that a record was saved on: which records carry it, and that
// it is no part of the identity of a revision, as a user of the brain CLI sees them.
import { expect, test } from "bun:test";
import { brainModule, git, saveArgs, seedRecord } from "./brain-harness.mjs";
import { outcome, setup, stored } from "./brain-setup.mjs";

test("a plan carries the branch and commit it was written on", async () => {
  const { brain } = await setup();
  const { id } = await stored(brain, { kind: "plan", topic: "cutover", title: "Cutover plan" }, "Step one.\n");
  const { provenance } = (await brain(["get", id])).json.record;
  expect(Object.keys(provenance)).toEqual(["branch", "revision"]);
  expect(typeof provenance.branch).toBe("string");
}, 30_000);

test("a plan without provenance is no record, whether it is new or stored", async () => {
  const { fixture, workspace, root, brain } = await setup();
  const plan = { kind: "plan", title: "Cutover plan", text: "Step one.\n" };
  const seed = (fields, mutate) => seedRecord(fixture, workspace, root, { ...plan, ...fields }, { mutate });
  // A checkout without a commit and on no branch still gives the two fields, each of them null.
  const unborn = await seed({ topic: "unborn", provenance: { branch: null, revision: null } });
  const bare = await seed({ topic: "bare", provenance: { branch: "main", revision: "a".repeat(40) } }, (document) => {
    document.metadata.provenance = "null";
  });

  const listing = (await brain(["list"])).json;
  expect(listing).toMatchObject({ status: "ok", complete: true, skipped: 1 });
  expect(listing.topics.map((topic) => topic.topic)).toEqual(["unborn"]);
  expect(outcome(await brain(["get", bare]))).toEqual([1, "conflict"]);
  expect((await brain(["get", unborn])).json.record.provenance).toEqual({ branch: null, revision: null });

  // The same check refuses a new plan, and any other kind may still have no provenance.
  const built = (fields) => seed(fields).then(() => "built", (error) => error.code);
  expect(await built({ topic: "new", provenance: null })).toBe("invalid");
  expect(await built({ topic: "new", kind: "decision", provenance: null })).toBe("built");
}, 30_000);

test("the provenance of a stored record is outside its ID, and every field the user supplied is inside", async () => {
  const { fixture, workspace, root, brain } = await setup();
  const fields = { title: "Original", text: "Approved body.", sources: ["docs/plan.md"] };
  const elsewhere = { branch: "feature", revision: "b".repeat(40) };
  const seed = (topic, mutate, extra = {}) => seedRecord(fixture, workspace, root, { topic, ...fields, ...extra }, { mutate });

  // The same record, stored with another provenance than this checkout would attach.
  const moved = await seed("moved", (document) => { document.metadata.provenance = JSON.stringify(elsewhere); });
  const parent = await seed("lineage", undefined, { text: "The first body." });
  const changed = [
    await seed("source", (document) => { document.metadata.sources = JSON.stringify(["docs/other.md"]); }),
    await seed("lineage", (document) => { document.metadata.supersedes = JSON.stringify([parent]); }),
    await seed("shape", (document) => { document.metadata.provenance = JSON.stringify({ branch: "feature" }); }),
  ];

  const listing = (await brain(["list"])).json;
  expect(listing).toMatchObject({ status: "ok", complete: true, skipped: changed.length });
  expect(listing.topics.map((topic) => [topic.topic, topic.heads.map((head) => head.id)])).toEqual([["lineage", [parent]], ["moved", [moved]]]);
  for (const id of changed) {
    const refused = await brain(["get", id]);
    expect([refused.status, refused.json.status], id).toEqual([1, "conflict"]);
  }

  // get returns the provenance that was stored, and the same save from here finds that record.
  expect((await brain(["get", moved])).json.record).toMatchObject({ id: moved, provenance: elsewhere, text: fields.text });
  const again = await brain(saveArgs({ topic: "moved", ...fields }), { input: fields.text });
  expect(again.json, again.stdout + again.stderr).toMatchObject({ status: "stored", id: moved, alreadyStored: true });
  expect(fixture.count("POST")).toBe(0);
}, 30_000);

test("a plan whose acknowledgement was lost keeps its IDs on another branch and at another commit", async () => {
  const { fixture, workspace, bankId, root, brain } = await setup();
  const repository = (...args) => git(root, workspace.env, ...args);
  const plan = saveArgs({ kind: "plan", topic: "cutover", title: "Cutover plan" });
  const rerun = () => brain(plan, { input: "Step one.\n" });
  repository("commit", "-q", "--allow-empty", "-m", "initial");
  const approvedOn = { branch: repository("symbolic-ref", "--short", "HEAD"), revision: repository("rev-parse", "HEAD") };

  fixture.switches.operations = "pending";
  fixture.switches.loseAcknowledgement = true;
  const first = await rerun();
  expect(outcome(first), first.stdout + first.stderr).toEqual([3, "pending"]);
  fixture.switches.loseAcknowledgement = false;

  // The live Git state changes twice while the retain is still in the queue.
  for (const change of [["checkout", "-q", "-b", "later"], ["commit", "-q", "--allow-empty", "-m", "second"]]) {
    repository(...change);
    const waiting = await rerun();
    expect(outcome(waiting), `${change[0]}: ${waiting.stdout}`).toEqual([3, "pending"]);
    expect(waiting.json, change[0]).toMatchObject({ id: first.json.id, operationId: first.json.operationId, attempt: 1 });
  }
  fixture.release();
  const done = await rerun();
  expect(outcome(done), done.stdout).toEqual([0, "stored"]);
  expect(repository("rev-parse", "HEAD")).not.toBe(approvedOn.revision);
  expect(done.json).toMatchObject({ id: first.json.id, operationId: first.json.operationId, alreadyStored: true, provenance: approvedOn });
  expect(fixture.count("POST")).toBe(1);
  expect(fixture.operations(bankId)).toHaveLength(1);
  expect((await brain(["get", first.json.id])).json.record.provenance).toEqual(approvedOn);
}, 30_000);

test("a save that asks for provenance is a conflict when the record is stored without it", async () => {
  const { fixture, workspace, root, brain } = await setup();
  const fields = { topic: "evidence", title: "Evidence" };
  const text = "A finding about code that is not merged.";
  git(root, workspace.env, "commit", "-q", "--allow-empty", "-m", "initial");

  // Every stored answer says what the record holds.
  const plain = await stored(brain, fields, text);
  expect(plain.provenance).toBeNull();
  expect(await stored(brain, fields, text)).toMatchObject({ id: plain.id, alreadyStored: true, provenance: null });

  const asked = await brain(saveArgs({ ...fields, provenance: true }), { input: text });
  expect(outcome(asked), asked.stdout).toEqual([1, "conflict"]);
  for (const part of [plain.id, "without a branch and a commit", "supersedes", "Nothing was saved"]) {
    expect(asked.json.message).toContain(part);
  }
  expect(fixture.count("POST")).toBe(1);

  // The way that the message names: a correction that supersedes the record.
  const correction = await stored(brain, { ...fields, supersedes: [plain.id], provenance: true }, text);
  expect(correction.id).not.toBe(plain.id);
  expect(correction.provenance).toEqual({
    branch: git(root, workspace.env, "symbolic-ref", "--short", "HEAD"), revision: git(root, workspace.env, "rev-parse", "HEAD"),
  });
  // A record that has provenance keeps it, and a save that asks for none is not refused.
  git(root, workspace.env, "commit", "-q", "--allow-empty", "-m", "second");
  for (const provenance of [true, false]) {
    const again = await stored(brain, { ...fields, supersedes: [plain.id], provenance }, text);
    expect(again, `provenance ${provenance}`).toMatchObject({ id: correction.id, alreadyStored: true, provenance: correction.provenance });
  }
  expect(fixture.count("POST")).toBe(2);
}, 30_000);

test("a save that asks for provenance is a conflict when another save stored the record without it first", async () => {
  const { fixture, workspace, root } = await setup();
  const { save } = await brainModule("brain-store.mjs");
  const context = { directory: root, readEnv: workspace.readEnv, home: workspace.home };
  const fields = { kind: "note", topic: "raced", title: "Raced", text: "Sent by two processes, one of which asks for provenance." };

  // The other process sends the same revision without provenance just before this retain arrives.
  // Both carry the same operation ID, so the server keeps the first payload.
  let other;
  fixture.onRequest = async ({ method }) => {
    if (other || method !== "POST") return;
    other = save(context, fields);
    await other;
  };
  const asked = await save(context, { ...fields, provenance: true }).then((result) => result.status, (error) => error.code);
  expect(await other).toMatchObject({ status: "stored", provenance: null });
  expect(asked).toBe("conflict");
  expect(fixture.operations(workspace.bankId)).toHaveLength(1);
}, 30_000);
