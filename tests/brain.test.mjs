// Save, get, list and corrections, as a user of the brain CLI sees them.
import { expect, onTestFinished, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createWorkspace, enabledCheckout, saveArgs, seedRecord, TAGS } from "./brain-harness.mjs";
import { scratch } from "./scratch.mjs";

const setup = (options) => enabledCheckout({ makeDir: scratch, onFinish: onTestFinished, ...options });
const ID = /^pstack\.brain\.v1\.[0-9a-f]{24}\.(note|decision|principle|plan)\.[a-z0-9-]+\.[0-9a-f]{32}$/;

async function stored(brain, fields, text) {
  const result = await brain(saveArgs(fields), { input: text });
  expect(result.json, result.stdout + result.stderr).toMatchObject({ status: "stored" });
  expect(result.status).toBe(0);
  return result.json.id;
}

async function topics(brain, ...args) {
  const result = await brain(["list", ...args]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return result.json.topics;
}

test("an approved text is stored exactly, and a new process reads the same bytes", async () => {
  const { fixture, bankId, root, brain } = await setup();
  const text = "\r\n  Décision: run the smoke test ✓\r\n\tsecond line 🧠  \r\n\n";
  const saved = await brain(
    saveArgs({ kind: "decision", topic: "release-gate", title: "Release gate", sources: ["tests/opencode-smoke.mjs"] }),
    { input: text },
  );
  expect(saved.status, saved.stdout + saved.stderr).toBe(0);
  expect(saved.json).toMatchObject({ status: "stored", attempt: 1 });
  expect(saved.json.id).toMatch(ID);
  expect(saved.json.id).toContain(".decision.release-gate.");

  const read = await brain(["get", saved.json.id, "--text"]);
  expect(read.status).toBe(0);
  expect(read.bytes.equals(Buffer.from(text, "utf8"))).toBe(true);

  const document = fixture.document(bankId, saved.json.id);
  expect(document.tags).toEqual([...TAGS].sort());
  expect(document.document_metadata).toEqual({
    schema: "pstack.brain.v1",
    category: "decision",
    title: "Release gate",
    text_sha256: createHash("sha256").update(text, "utf8").digest("hex"),
    sources: '["tests/opencode-smoke.mjs"]',
    provenance: "null",
    supersedes: "[]",
  });

  const record = (await brain(["get", saved.json.id])).json.record;
  expect(record).toMatchObject({
    id: saved.json.id, kind: "decision", topic: "release-gate", title: "Release gate", text,
    sources: ["tests/opencode-smoke.mjs"], supersedes: [], provenance: null,
  });
  expect(existsSync(join(root, "brain"))).toBe(false);
}, 30_000);

test("a plan carries the branch and commit it was written on", async () => {
  const { brain } = await setup();
  const id = await stored(brain, { kind: "plan", topic: "cutover", title: "Cutover plan" }, "Step one.\n");
  const { provenance } = (await brain(["get", id])).json.record;
  expect(Object.keys(provenance)).toEqual(["branch", "revision"]);
  expect(typeof provenance.branch).toBe("string");
}, 30_000);

test("a tagged document that is not a verified record is skipped by list and refused by get", async () => {
  const { fixture, workspace, bankId, root, brain } = await setup();
  fixture.seed(bankId, { id: "legacy-note-1", text: "An older note outside the namespace.", tags: TAGS, metadata: { title: "Legacy" } });
  const forged = await seedRecord(fixture, workspace, root, { topic: "forged", title: "Original title", text: "Forged body." }, {
    mutate: (document) => { document.metadata.title = "Edited after the fact"; },
  });
  const swapped = await seedRecord(fixture, workspace, root, { topic: "swapped", title: "Swapped text", text: "Approved body." }, {
    mutate: (document) => { document.text = "A body nobody approved."; },
  });
  const shared = await seedRecord(fixture, workspace, root, { topic: "shared", title: "Shared", text: "Tagged for two projects." }, {
    mutate: (document) => { document.tags = [...document.tags, "project:other"]; },
  });
  const intact = await seedRecord(fixture, workspace, root, { topic: "intact", title: "Intact", text: "Untouched." });

  const listing = (await brain(["list"])).json;
  expect(listing).toMatchObject({ status: "ok", complete: true, skipped: 3 });
  // The swapped text shows only on an exact get: a listing carries no text to check.
  expect(listing.topics.map((topic) => topic.topic)).toEqual(["intact", "swapped"]);
  expect((await brain(["get", intact, "--text"])).stdout).toBe("Untouched.");

  const legacy = await brain(["get", "legacy-note-1", "--text"]);
  expect([legacy.status, legacy.json.status]).toEqual([1, "invalid"]);
  for (const [id, text] of [[forged, "Forged body."], [swapped, "A body nobody approved."], [shared, "Tagged for two projects."]]) {
    const refused = await brain(["get", id, "--text"]);
    expect([refused.status, refused.json.status], id).toEqual([1, "conflict"]);
    expect(refused.stdout + refused.stderr).not.toContain(text);
  }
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

test("two topics with the same title stay separate", async () => {
  const { brain } = await setup();
  const first = await stored(brain, { topic: "alpha", title: "Same title" }, "Alpha body.");
  const second = await stored(brain, { topic: "beta", title: "Same title" }, "Beta body.");
  const listed = await topics(brain);
  expect(listed.map((topic) => [topic.topic, topic.revisions, topic.heads.map((head) => head.id)]))
    .toEqual([["alpha", 1, [first]], ["beta", 1, [second]]]);
}, 30_000);

test("list filters by kind, by title, and by text through the server's search", async () => {
  const { fixture, brain } = await setup();
  await stored(brain, { kind: "note", topic: "packaging", title: "Packaging rules" }, "Run the smoke test before a release.");
  await stored(brain, { kind: "decision", topic: "database", title: "Database choice" }, "We keep Postgres. Marker: Needle-In-Text.");

  expect((await topics(brain, "--kind", "decision")).map((topic) => topic.topic)).toEqual(["database"]);
  expect((await topics(brain, "--query", "PACKAGING")).map((topic) => topic.topic)).toEqual(["packaging"]);
  expect(fixture.count("GET", /[?&]q=packaging/i)).toBeGreaterThan(0);
  expect((await topics(brain, "--query", "needle-in-text")).map((topic) => topic.topic)).toEqual(["database"]);
  expect(await topics(brain, "--query", "no-such-words")).toEqual([]);
  // The server's search also matches document IDs. An ID match alone is not a text match.
  expect(await topics(brain, "--query", "pstack.brain.v1")).toEqual([]);
}, 30_000);

test("a search that matches one of two competing heads lists the topic with both heads", async () => {
  const { fixture, workspace, root, brain } = await setup();
  const topic = { kind: "decision", topic: "cache", title: "Cache choice" };
  const first = await seedRecord(fixture, workspace, root, { ...topic, text: "Use Redis. Marker: only-in-the-first." });
  const second = await seedRecord(fixture, workspace, root, { ...topic, text: "Use Memcached." });
  expect((await topics(brain))[0].heads).toHaveLength(2);

  // One head alone would make the topic look resolved.
  const found = await topics(brain, "--query", "only-in-the-first");
  expect(found.map((listed) => listed.topic)).toEqual(["cache"]);
  expect(found[0].heads.map((head) => head.id).sort()).toEqual([first, second].sort());
  expect(await topics(brain, "--query", "no-such-words")).toEqual([]);
}, 30_000);

test("malformed input is invalid and reaches no server", async () => {
  const { fixture, brain } = await setup();
  const valid = { kind: "note", topic: "input", title: "Input" };
  const cases = [
    ["an unknown kind", { ...valid, kind: "memo" }, "Body."],
    ["a topic that is not a key", { ...valid, topic: "Not A Key" }, "Body."],
    ["a title with two lines", { ...valid, title: "one\ntwo" }, "Body."],
    ["an empty text", valid, ""],
    ["a text of white space only", valid, " \r\n\t "],
    ["an oversized text", valid, "x".repeat(200_001)],
    ["a text that is not UTF-8", valid, Buffer.from([0x61, 0xff, 0xfe, 0x62])],
    ["a parent that is not a record ID", { ...valid, supersedes: ["not-a-record"] }, "Body."],
  ];
  for (const [name, fields, input] of cases) {
    const result = await brain(saveArgs(fields), { input });
    expect([result.status, result.json?.status], name).toEqual([1, "invalid"]);
  }
  const listed = await brain(["list", "--kind", "memo"]);
  expect([listed.status, listed.json.status]).toEqual([1, "invalid"]);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("a bank that does not keep document text is unavailable", async () => {
  const { fixture, brain } = await setup();
  const id = await stored(brain, { topic: "text-storage", title: "Text storage" }, "Body.");
  fixture.switches.nullText = true;
  const read = await brain(["get", id, "--text"]);
  expect([read.status, read.json.status]).toEqual([1, "unavailable"]);
  const saved = await brain(saveArgs({ topic: "text-storage-two", title: "Text storage two" }), { input: "Body two." });
  expect([saved.status, saved.json.status]).toEqual([1, "unavailable"]);
}, 30_000);

test("--help exits 0 and an unknown command or option exits 2", async () => {
  const workspace = createWorkspace({ makeDir: scratch, apiUrl: "http://127.0.0.1:9" });
  const { brain } = workspace.checkout();
  const help = await brain(["--help"]);
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("save --kind");
  expect((await brain(["forget"])).status).toBe(2);
  expect((await brain(["list", "--everything"])).status).toBe(2);
  expect((await brain([])).status).toBe(2);
  expect((await brain(["save", "--kind", "note"], { input: "Body." })).status).toBe(2);
}, 30_000);

test("a correction replaces the head, and a stale or parentless revision is a conflict", async () => {
  const { fixture, brain } = await setup();
  const topic = { kind: "decision", topic: "retries", title: "Retry policy" };
  const first = await stored(brain, topic, "Retry three times.");
  const second = await stored(brain, { ...topic, supersedes: [first] }, "Retry five times.");
  const [listed] = await topics(brain);
  expect(listed).toMatchObject({ kind: "decision", topic: "retries", lineage: "verified", revisions: 2 });
  expect(listed.heads.map((head) => head.id)).toEqual([second]);
  expect(listed.heads[0].supersedes).toEqual([first]);

  const posts = fixture.count("POST");
  const stale = await brain(saveArgs({ ...topic, supersedes: [first] }), { input: "Retry seven times." });
  expect([stale.status, stale.json.status]).toEqual([1, "conflict"]);
  expect(stale.json.message).toContain(second);
  const root = await brain(saveArgs(topic), { input: "Never retry." });
  expect([root.status, root.json.status]).toEqual([1, "conflict"]);
  expect(root.json.message).toContain(second);

  const otherTopic = await brain(saveArgs({ ...topic, topic: "timeouts", supersedes: [second] }), { input: "Time out." });
  expect([otherTopic.status, otherTopic.json.status]).toEqual([1, "invalid"]);
  const otherKind = await brain(saveArgs({ ...topic, kind: "note", supersedes: [second] }), { input: "A note." });
  expect([otherKind.status, otherKind.json.status]).toEqual([1, "invalid"]);
  expect(fixture.count("POST")).toBe(posts);
  expect((await topics(brain))[0].heads.map((head) => head.id)).toEqual([second]);
}, 30_000);

test("two concurrent corrections leave two heads until a resolution names both", async () => {
  const { fixture, bankId, brain } = await setup();
  const topic = { kind: "principle", topic: "review", title: "Review rule" };
  const root = await stored(brain, topic, "One reviewer.");

  // Both corrections pass the lineage check before either one lands.
  fixture.switches.operations = "pending";
  const racing = ["Two reviewers.", "Three reviewers."].map((text) => brain(saveArgs({ ...topic, supersedes: [root] }), { input: text }));
  await fixture.waitFor(() => fixture.operations(bankId).filter((operation) => operation.status === "pending").length === 2);
  fixture.switches.operations = "complete";
  fixture.release();
  const landed = await Promise.all(racing);
  expect(landed.map((result) => result.json.status)).toEqual(["stored", "stored"]);
  const heads = landed.map((result) => result.json.id).sort();

  let [listed] = await topics(brain);
  expect(listed.heads.map((head) => head.id).sort()).toEqual(heads);
  expect(listed).toMatchObject({ lineage: "verified", revisions: 3 });

  const partial = await brain(saveArgs({ ...topic, supersedes: [heads[0]] }), { input: "Four reviewers." });
  expect([partial.status, partial.json.status]).toEqual([1, "conflict"]);
  for (const head of heads) expect(partial.json.message).toContain(head);

  const resolved = await stored(brain, { ...topic, supersedes: heads }, "Two reviewers, decided.");
  [listed] = await topics(brain);
  expect(listed.heads.map((head) => head.id)).toEqual([resolved]);
  expect(listed.revisions).toBe(4);
}, 60_000);

test("a vault that already exists stays byte-identical, and no command creates one", async () => {
  const { root, brain } = await setup();
  const vault = join(root, "brain");
  mkdirSync(vault);
  const index = "# My vault\n\nHandwritten entry.\n<!-- pstack:brain:start -->\n## Vault notes\n\n- [old](old.md)\n<!-- pstack:brain:end -->\n";
  writeFileSync(join(vault, "index.md"), index);
  writeFileSync(join(vault, "old.md"), "# Old note\n");

  expect((await brain(["enable"])).status).toBe(0);
  const id = await stored(brain, { topic: "vault", title: "Vault" }, "Stored in Hindsight.");
  expect((await brain(["list"])).status).toBe(0);
  expect((await brain(["get", id])).status).toBe(0);
  expect((await brain(["status"])).status).toBe(0);

  expect(readFileSync(join(vault, "index.md"), "utf8")).toBe(index);
  expect(readdirSync(vault).sort()).toEqual(["index.md", "old.md"]);
  expect(readFileSync(join(vault, "old.md"), "utf8")).toBe("# Old note\n");
}, 30_000);
