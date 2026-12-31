// Retry after a restart and bounded pagination, as a user of the brain CLI sees them.
import { expect, onTestFinished, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { brainModule, enabledCheckout, saveArgs, seedRecord } from "./brain-harness.mjs";
import { scratch } from "./scratch.mjs";

const setup = (options) => enabledCheckout({ makeDir: scratch, onFinish: onTestFinished, ...options });
const outcome = (result) => [result.status, result.json?.status];
const note = { kind: "note", topic: "retry", title: "Retry" };

async function stored(brain, fields, text) {
  const result = await brain(saveArgs(fields), { input: text });
  expect(outcome(result), result.stdout + result.stderr).toEqual([0, "stored"]);
  return result.json;
}

test("a lost acknowledgement is pending, and the same command in a new process finds the revision stored", async () => {
  const { fixture, bankId, brain } = await setup();
  fixture.switches.loseAcknowledgement = true;
  const first = await brain(saveArgs(note), { input: "Survives a lost reply." });
  expect(outcome(first), first.stdout + first.stderr).toEqual([3, "pending"]);

  fixture.switches.loseAcknowledgement = false;
  const second = await brain(saveArgs(note), { input: "Survives a lost reply." });
  expect(outcome(second)).toEqual([0, "stored"]);
  expect(second.json).toMatchObject({ id: first.json.id, operationId: first.json.operationId, attempt: 1, alreadyStored: true });
  expect(fixture.operations(bankId)).toEqual([{ id: first.json.operationId, status: "completed" }]);
  expect((await brain(["get", first.json.id, "--text"])).stdout).toBe("Survives a lost reply.");
}, 30_000);

test("an operation that stays pending is reported as pending, and a rerun sends no second retain", async () => {
  const { fixture, workspace, bankId, root, brain } = await setup();
  fixture.switches.operations = "pending";
  // A child process waits about 20 s for the operation. Only the store module takes a shorter budget.
  const { save } = await brainModule("brain-store.mjs");
  const first = await save(
    { directory: root, readEnv: workspace.readEnv, home: workspace.home, pollBudgetMs: 400 },
    { ...note, text: "Still in the queue." },
  );
  expect(first).toMatchObject({ status: "pending", attempt: 1 });
  expect(fixture.count("POST")).toBe(1);

  const rerun = await brain(saveArgs(note), { input: "Still in the queue." });
  expect(outcome(rerun)).toEqual([3, "pending"]);
  expect(rerun.json).toMatchObject({ id: first.id, operationId: first.operationId });
  expect(fixture.count("POST")).toBe(1);
  const second = await brain(saveArgs({ ...note, attempt: 2 }), { input: "Still in the queue." });
  expect(outcome(second)).toEqual([1, "conflict"]);
  expect(fixture.count("POST")).toBe(1);

  fixture.release();
  const done = await brain(saveArgs(note), { input: "Still in the queue." });
  expect(outcome(done)).toEqual([0, "stored"]);
  expect(done.json.id).toBe(first.id);
  expect(fixture.operations(bankId)).toHaveLength(1);
}, 30_000);

test("a save cancelled while it waits for the operation fails as unavailable, and names the cancellation", async () => {
  const { fixture, workspace, root } = await setup();
  fixture.switches.operations = "pending";
  const { save } = await brainModule("brain-store.mjs");
  const { BrainError } = await brainModule("brain-error.mjs");
  const controller = new AbortController();
  const failure = save(
    { directory: root, readEnv: workspace.readEnv, home: workspace.home, signal: controller.signal, pollBudgetMs: 10_000 },
    { ...note, text: "Cancelled while it waits." },
  ).then(() => undefined, (error) => error);

  // After the retain, each answer about the operation is followed by a sleep of 250 ms or more.
  // The abort arrives 50 ms into one of those sleeps.
  const asked = () => fixture.count("GET", /\/operations\//);
  while (fixture.count("POST") === 0) await sleep(5);
  for (const seen = asked(); asked() === seen; ) await sleep(5);
  await sleep(50);
  controller.abort();

  const error = await failure;
  expect(error).toBeInstanceOf(BrainError);
  expect(error.code).toBe("unavailable");
  expect(error.message).toContain("the request was cancelled");
  expect(fixture.count("POST")).toBe(1);
}, 30_000);

test("a failed operation reports the next attempt, and that attempt stores the revision", async () => {
  const { fixture, bankId, brain } = await setup();
  fixture.switches.operations = "fail";
  const failed = await brain(saveArgs(note), { input: "Second time lucky." });
  expect(outcome(failed), failed.stdout + failed.stderr).toEqual([1, "failed"]);
  expect(failed.json).toMatchObject({ attempt: 1, nextAttempt: 2 });
  const again = await brain(saveArgs(note), { input: "Second time lucky." });
  expect(outcome(again)).toEqual([1, "failed"]);
  expect(fixture.count("POST")).toBe(1);

  fixture.switches.operations = "complete";
  const retried = await brain(saveArgs({ ...note, attempt: 2 }), { input: "Second time lucky." });
  expect(outcome(retried), retried.stdout + retried.stderr).toEqual([0, "stored"]);
  expect(retried.json).toMatchObject({ id: failed.json.id, attempt: 2 });
  expect(retried.json.operationId).not.toBe(failed.json.operationId);
  expect(fixture.operations(bankId).map((operation) => operation.status)).toEqual(["failed", "completed"]);
}, 30_000);

test("the error text of a failed operation never reaches the output", async () => {
  const { fixture, workspace, brain } = await setup();
  const token = "secret-token-value";
  workspace.configure({ apiToken: token });
  fixture.switches.operations = "fail";
  // The token starts before character 200 and ends after it, where a cut would keep a part of it.
  fixture.switches.failure = `SERVER-TEXT-MARKER ${"x".repeat(170)} ${token} and the text after it`;
  const failed = await brain(saveArgs(note), { input: "Fails on the server." });
  expect(outcome(failed), failed.stdout + failed.stderr).toEqual([1, "failed"]);
  expect(failed.json).toMatchObject({ attempt: 1, nextAttempt: 2 });
  expect(typeof failed.json.operationId).toBe("string");
  for (const leaked of ["SERVER-TEXT-MARKER", "xxxx", token, token.slice(0, 8), "the text after it"]) {
    expect(failed.stdout + failed.stderr, leaked).not.toContain(leaked);
  }
}, 30_000);

test("a second attempt without a failed first attempt is a conflict", async () => {
  const { fixture, brain } = await setup();
  const early = await brain(saveArgs({ ...note, attempt: 2 }), { input: "No first attempt." });
  expect(outcome(early)).toEqual([1, "conflict"]);
  const bad = await brain(saveArgs({ ...note, attempt: 0 }), { input: "No first attempt." });
  expect(outcome(bad)).toEqual([1, "invalid"]);
  expect(fixture.count("POST")).toBe(0);
}, 30_000);

test("rerunning a stored correction succeeds although its parent is no longer a head", async () => {
  const { fixture, bankId, brain } = await setup();
  const first = await stored(brain, note, "Version one.");
  const second = await stored(brain, { ...note, supersedes: [first.id] }, "Version two.");
  await stored(brain, { ...note, supersedes: [second.id] }, "Version three.");
  const posts = fixture.count("POST");

  const rerun = () => brain(saveArgs({ ...note, supersedes: [first.id] }), { input: "Version two." });
  for (const result of [await rerun(), (fixture.forgetOperations(bankId), await rerun())]) {
    expect(outcome(result), result.stdout).toEqual([0, "stored"]);
    expect(result.json).toMatchObject({ id: second.id, operationId: second.operationId, alreadyStored: true });
  }
  expect(fixture.count("POST")).toBe(posts);
  // The same parent with another text is a new revision, and that one is stale.
  expect(outcome(await brain(saveArgs({ ...note, supersedes: [first.id] }), { input: "Version two, reworded." }))).toEqual([1, "conflict"]);
}, 30_000);

test("the same revision saved to a second bank on the same server is stored there too", async () => {
  const { fixture, workspace, brain } = await setup();
  const first = await stored(brain, note, "One text, two banks.");
  workspace.configure({ bankId: "second-bank" });
  const second = await stored(brain, note, "One text, two banks.");
  expect(second.id).toBe(first.id);
  expect(second.alreadyStored).toBeUndefined();
  expect(second.operationId).not.toBe(first.operationId);
  expect(fixture.document("second-bank", first.id).original_text).toBe("One text, two banks.");
}, 30_000);

test("different data at the revision ID is a conflict", async () => {
  const { fixture, bankId, brain } = await setup();
  const saved = await stored(brain, note, "The approved text.");
  const document = fixture.document(bankId, saved.id);
  fixture.seed(bankId, { id: saved.id, text: "Another text.", tags: document.tags, metadata: document.document_metadata });
  const posts = fixture.count("POST");
  const rerun = await brain(saveArgs(note), { input: "The approved text." });
  expect(outcome(rerun)).toEqual([1, "conflict"]);
  expect(fixture.count("POST")).toBe(posts);
}, 30_000);

async function seeded(count) {
  const context = await setup();
  const start = Date.parse("2026-03-01T00:00:00Z");
  const ids = [];
  for (let index = 0; index < count; index++) {
    ids.push(await seedRecord(context.fixture, context.workspace, context.root,
      { topic: `topic-${String(index).padStart(3, "0")}`, title: `Topic ${index}`, text: `Body ${index}.` },
      { createdAt: new Date(start + index).toISOString() }));
  }
  return { ...context, ids };
}

test("230 records list completely across pages, and a record created meanwhile does not disturb them", async () => {
  const { fixture, workspace, brain, ids } = await seeded(230);
  let created = 0;
  fixture.onList = ({ offset }) => {
    if (offset !== 100) return;
    created++;
    fixture.seed(workspace.bankId, { id: `created-meanwhile-${created}`, text: "New.", tags: fixture.document(workspace.bankId, ids[0]).tags });
  };
  const listing = (await brain(["list"])).json;
  expect(created).toBe(1);
  expect(listing).toMatchObject({ status: "ok", complete: true, skipped: 0 });
  expect(listing.topics).toHaveLength(230);
  expect(listing.topics.map((topic) => topic.heads[0].id).sort()).toEqual([...ids].sort());
  expect(fixture.count("GET", /offset=200/)).toBe(1);

  fixture.onList = undefined;
  expect((await brain(["status"])).json).toMatchObject({ records: 230, complete: true });
  const newest = ids.at(-1);
  const correction = await stored(brain, { topic: "topic-229", title: "Topic 229", supersedes: [newest] }, "Body 229, corrected.");
  expect(correction.id).not.toBe(newest);
}, 60_000);

test("an interrupted traversal is reported as incomplete and refuses a correction", async () => {
  const { fixture, bankId, brain, ids } = await seeded(230);
  const correct = () => brain(saveArgs({ topic: "topic-229", title: "Topic 229", supersedes: [ids.at(-1)] }), { input: "Corrected." });
  let removed = 0;
  const interruptions = [
    ["a document deleted between pages", () => {
      fixture.onList = ({ offset }) => { if (offset === 100) fixture.remove(bankId, ids[removed++]); };
    }],
    ["a dropped connection on a later page", () => {
      fixture.onList = ({ offset }) => (offset >= 100 ? "drop" : undefined);
    }],
    ["an estimated total", () => {
      fixture.onList = undefined;
      fixture.switches.estimate = true;
    }],
  ];
  for (const [name, arrange] of interruptions) {
    arrange();
    const listing = await brain(["list"]);
    expect(listing.status, name).toBe(0);
    expect(listing.json, name).toMatchObject({ status: "ok", complete: false });
    expect(typeof listing.json.reason, name).toBe("string");
    const status = (await brain(["status"])).json;
    expect(status, name).toMatchObject({ status: "ok", complete: false });
    const correction = await correct();
    expect(outcome(correction), name).toEqual([1, "conflict"]);
  }
  expect(removed).toBeGreaterThan(0);
  expect(fixture.count("POST")).toBe(0);

  fixture.switches.estimate = false;
  expect(outcome(await correct())).toEqual([0, "stored"]);
}, 120_000);
