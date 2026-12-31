// Retry after a restart and bounded pagination, as a user of the brain CLI sees them.
import { expect, onTestFinished, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { brainModule, enabledCheckout, git, saveArgs, seedRecord } from "./brain-harness.mjs";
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
  expect(done.json).toMatchObject({ id: first.json.id, operationId: first.json.operationId, alreadyStored: true });
  expect(fixture.count("POST")).toBe(1);
  expect(fixture.operations(bankId)).toHaveLength(1);
  expect(repository("rev-parse", "HEAD")).not.toBe(approvedOn.revision);
  expect((await brain(["get", first.json.id])).json.record.provenance).toEqual(approvedOn);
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
  // Another attempt number gets the answer for the attempt that is in the queue.
  const second = await brain(saveArgs({ ...note, attempt: 2 }), { input: "Still in the queue." });
  expect(outcome(second)).toEqual([3, "pending"]);
  expect(second.json).toMatchObject({ id: first.id, operationId: first.operationId, attempt: 1 });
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

test("the status of the operation and the exact document decide the answer of a rerun", async () => {
  const { fixture, workspace, bankId, root, brain } = await setup();
  const { save } = await brainModule("brain-store.mjs");
  const context = { directory: root, readEnv: workspace.readEnv, home: workspace.home, pollBudgetMs: 0 };
  // [operation status, exact document present, answer of the rerun, retains the rerun sends]
  const cells = [
    ["pending", true, "pending", 0], ["pending", false, "pending", 0],
    ["processing", true, "pending", 0], ["processing", false, "pending", 0],
    ["completed", true, "stored", 0], ["completed", false, "pending", 0],
    ["failed", true, "stored", 0], ["failed", false, "failed", 0],
    ["cancelled", true, "stored", 0], ["cancelled", false, "failed", 0],
    ["not_found", true, "stored", 0], ["not_found", false, "stored", 1],
  ];
  for (const [status, present, answer, retains] of cells) {
    const name = `${status}, document ${present ? "present" : "absent"}`;
    const fields = { ...note, topic: `cell-${status.replace("_", "-")}-${present ? "present" : "absent"}` };
    // The first save leaves an operation, and a document only when the cell has one.
    fixture.switches.operations = present ? "complete" : "pending";
    const first = await save(context, { ...fields, text: name });
    if (status === "not_found") fixture.forgetOperations(bankId);
    else fixture.setOperationStatus(bankId, first.operationId, status);
    fixture.switches.operations = "complete";

    const posts = fixture.count("POST");
    const rerun = await brain(saveArgs(fields), { input: name });
    expect(rerun.json?.status, `${name}: ${rerun.stdout}${rerun.stderr}`).toBe(answer);
    expect(rerun.json.id, name).toBe(first.id);
    expect(fixture.count("POST") - posts, name).toBe(retains);
    if (answer === "stored") expect(rerun.json.alreadyStored, name).toBe(retains === 0 ? true : undefined);
    // An answer names the operation that decided it, and none when the server knows none.
    expect(rerun.json.operationId, name).toBe(status === "not_found" && present ? undefined : first.operationId);
    if (answer === "failed") expect(rerun.json.nextAttempt, name).toBe(2);
  }
}, 60_000);

test("a completed operation without its document stays pending, sends no second retain, and blocks attempt 2", async () => {
  const { fixture, workspace, root, brain } = await setup();
  const { save } = await brainModule("brain-store.mjs");
  const context = { directory: root, readEnv: workspace.readEnv, home: workspace.home };
  fixture.switches.operations = "hollow";
  const first = await save({ ...context, pollBudgetMs: 400 }, { ...note, text: "Completed, not readable." });
  expect(first).toMatchObject({ status: "pending", attempt: 1 });
  expect(first.nextAttempt).toBeUndefined();

  const rerun = await brain(saveArgs(note), { input: "Completed, not readable." });
  expect(outcome(rerun), rerun.stdout).toEqual([3, "pending"]);
  const second = await brain(saveArgs({ ...note, attempt: 2 }), { input: "Completed, not readable." });
  expect(outcome(second), second.stdout).toEqual([3, "pending"]);
  expect(second.json).toMatchObject({ operationId: first.operationId, attempt: 1 });
  expect(fixture.count("POST")).toBe(1);

  fixture.release();
  const done = await brain(saveArgs(note), { input: "Completed, not readable." });
  expect(outcome(done)).toEqual([0, "stored"]);
  expect(done.json).toMatchObject({ id: first.id, operationId: first.operationId, alreadyStored: true });

  // A document that becomes readable while the save still waits is found by the same save.
  const waiting = save({ ...context, pollBudgetMs: 10_000 }, { ...note, topic: "late", text: "Readable a moment later." });
  await fixture.waitFor(() => fixture.count("POST") === 2 && fixture.count("GET", /\/documents\/[^?]*late/) >= 2);
  fixture.release();
  expect(await waiting).toMatchObject({ status: "stored", attempt: 1 });
  expect(fixture.count("POST")).toBe(2);
}, 30_000);

test("a failed operation whose document is stored answers stored at once", async () => {
  const { fixture, brain } = await setup();
  fixture.switches.operations = "fail-stored";
  const saved = await brain(saveArgs(note), { input: "Stored by an operation that reports a failure." });
  expect(outcome(saved), saved.stdout + saved.stderr).toEqual([0, "stored"]);
  expect(saved.json.nextAttempt).toBeUndefined();
  expect((await brain(["get", saved.json.id, "--text"])).stdout).toBe("Stored by an operation that reports a failure.");
  expect(fixture.count("POST")).toBe(1);
}, 30_000);

test("the state of the revision decides the answer, whatever attempt number the caller names", async () => {
  const { fixture, workspace, root, brain } = await setup();
  const { save } = await brainModule("brain-store.mjs");
  const context = { directory: root, readEnv: workspace.readEnv, home: workspace.home, pollBudgetMs: 0 };
  const text = "One revision, three attempt numbers.";
  const ask = (attempt) => brain(saveArgs({ ...note, attempt }), { input: text });

  fixture.switches.operations = "fail";
  const first = await save(context, { ...note, text });
  expect(first).toMatchObject({ status: "failed", attempt: 1, nextAttempt: 2 });
  // Only attempt 1 exists, and it is dead: attempt 3 is not the next one.
  const early = await ask(3);
  expect(outcome(early), early.stdout).toEqual([1, "conflict"]);
  expect(early.json.message).toContain("Run the save again with attempt 2");

  // Attempt 1 failed, attempt 2 is in the queue, attempt 3 was never sent, and the document is readable.
  fixture.switches.operations = "pending";
  const second = await save(context, { ...note, text, attempt: 2 });
  expect(second).toMatchObject({ status: "pending", id: first.id, attempt: 2 });
  expect(await seedRecord(fixture, workspace, root, { ...note, text })).toBe(first.id);
  const answers = async (exit, status, extra = {}) => {
    for (const attempt of [1, 2, 3]) {
      const answer = await ask(attempt);
      expect(outcome(answer), `attempt ${attempt}: ${answer.stdout}`).toEqual([exit, status]);
      expect(answer.json, `attempt ${attempt}`).toMatchObject({ id: first.id, operationId: second.operationId, attempt: 2, ...extra });
    }
  };
  await answers(3, "pending");
  fixture.release();
  await answers(0, "stored", { alreadyStored: true });
  expect(fixture.count("POST")).toBe(2);
}, 60_000);

test("other text at the ID of a revision is a conflict while its operation is still running", async () => {
  const { fixture, workspace, bankId, root, brain } = await setup();
  const { save } = await brainModule("brain-store.mjs");
  const context = { directory: root, readEnv: workspace.readEnv, home: workspace.home };
  const replace = (fields) => seedRecord(fixture, workspace, root, fields, { mutate: (document) => { document.text = "Text that nobody approved."; } });
  fixture.switches.operations = "pending";

  for (const status of ["pending", "processing"]) {
    const fields = { ...note, topic: `replaced-${status}`, text: `Approved while ${status}.` };
    const first = await save({ ...context, pollBudgetMs: 0 }, fields);
    fixture.setOperationStatus(bankId, first.operationId, status);
    expect(await replace(fields)).toBe(first.id);
    const rerun = await brain(saveArgs(fields), { input: fields.text });
    expect(outcome(rerun), `${status}: ${rerun.stdout}`).toEqual([1, "conflict"]);
  }
  expect(fixture.count("POST")).toBe(2);

  // The save that sent the retain also reads the document while it waits.
  const fields = { ...note, topic: "replaced-waiting", text: "Approved, then replaced." };
  const waiting = save({ ...context, pollBudgetMs: 5000 }, fields).then((result) => result.status, (error) => error.code);
  await fixture.waitFor(() => fixture.count("POST") === 3);
  await replace(fields);
  expect(await waiting).toBe("conflict");
}, 60_000);

test("a document that cannot be read while a save waits does not end the save", async () => {
  const { fixture, workspace, root } = await setup();
  const { save } = await brainModule("brain-store.mjs");
  fixture.switches.operations = "pending";
  // The two reads of the document that follow the retain get no answer.
  let failures = 2;
  fixture.onRequest = ({ method, path }) => {
    if (method !== "GET" || !/\/documents\/./.test(path) || fixture.count("POST") === 0 || failures === 0) return undefined;
    failures--;
    return "drop";
  };
  const waiting = save(
    { directory: root, readEnv: workspace.readEnv, home: workspace.home, pollBudgetMs: 10_000 },
    { ...note, text: "Read back after two failures." },
  ).then((result) => result.status, (error) => `${error.code}: ${error.message}`);
  await Promise.race([waiting, fixture.waitFor(() => failures === 0)]);
  fixture.release();
  expect(await waiting).toBe("stored");
  expect([failures, fixture.count("POST")]).toEqual([0, 1]);
}, 30_000);

test("the last allowed attempt fails without naming a next attempt", async () => {
  const { fixture, workspace, root, brain } = await setup();
  const { save } = await brainModule("brain-store.mjs");
  const context = { directory: root, readEnv: workspace.readEnv, home: workspace.home, pollBudgetMs: 0 };
  fixture.switches.operations = "fail";
  let last;
  for (let attempt = 1; attempt <= 20; attempt++) {
    last = await save(context, { ...note, text: "Fails twenty times.", attempt });
    expect(last.status, `attempt ${attempt}`).toBe("failed");
    if (attempt < 20) expect(last.nextAttempt, `attempt ${attempt}`).toBe(attempt + 1);
    // An earlier attempt number sends nothing, and names the attempt after the last failed one.
    if (attempt === 2) {
      expect(await save(context, { ...note, text: "Fails twenty times.", attempt: 1 }))
        .toMatchObject({ status: "failed", operationId: last.operationId, attempt: 2, nextAttempt: 3 });
    }
  }
  expect(Object.hasOwn(last, "nextAttempt")).toBe(false);
  expect(last.message).toContain("attempt limit");
  expect(last.message).toContain("Nothing was stored");

  for (const attempt of [3, 20]) {
    const rerun = await brain(saveArgs({ ...note, attempt }), { input: "Fails twenty times." });
    expect(outcome(rerun), `attempt ${attempt}`).toEqual([1, "failed"]);
    expect(rerun.json, `attempt ${attempt}`).toMatchObject({ operationId: last.operationId, attempt: 20 });
    expect(Object.hasOwn(rerun.json, "nextAttempt"), `attempt ${attempt}`).toBe(false);
  }
  expect(outcome(await brain(saveArgs({ ...note, attempt: 21 }), { input: "Fails twenty times." }))).toEqual([1, "invalid"]);
  expect(fixture.count("POST")).toBe(20);
}, 60_000);

test("a second attempt without a failed first attempt is a conflict", async () => {
  const { fixture, brain } = await setup();
  for (const attempt of [2, 3]) {
    const early = await brain(saveArgs({ ...note, attempt }), { input: "No first attempt." });
    expect(outcome(early), `attempt ${attempt}`).toEqual([1, "conflict"]);
    expect(early.json.message, `attempt ${attempt}`).toContain("Run the save again with attempt 1");
  }
  // The search for the last attempt stops at the first one that the server does not know: each
  // of the two saves asked one question.
  expect(fixture.count("GET", /\/operations\//)).toBe(2);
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
  const known = await rerun();
  expect(outcome(known), known.stdout).toEqual([0, "stored"]);
  expect(known.json).toMatchObject({ id: second.id, operationId: second.operationId, attempt: 1, alreadyStored: true });
  // The server no longer keeps the operation, so the answer names none.
  fixture.forgetOperations(bankId);
  const forgotten = await rerun();
  expect(outcome(forgotten), forgotten.stdout).toEqual([0, "stored"]);
  expect(forgotten.json).toMatchObject({ id: second.id, alreadyStored: true });
  expect(["operationId", "attempt"].filter((field) => Object.hasOwn(forgotten.json, field))).toEqual([]);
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

test("a text search reports whether the server returned every match", async () => {
  const { fixture, brain } = await setup();
  await stored(brain, { ...note, topic: "search-one" }, "First body with the word needle.");
  await stored(brain, { ...note, topic: "search-two" }, "Second body with the word needle.");
  const search = async (query) => (await brain(["list", "--query", query])).json;

  expect(await search("needle")).toMatchObject({ complete: true, search: { query: "needle", textSearchComplete: true } });
  // Every match here is a match in the document ID. Such a document counts as received.
  const byId = await search("pstack.brain.v1");
  expect(byId.topics).toEqual([]);
  expect(byId.search.textSearchComplete).toBe(true);

  const faults = [
    ["an empty page while the total says 2", () => ({ items: [], total: 2 })],
    ["a total larger than the documents returned", () => ({ total: 3 })],
    ["an estimated total", () => ({ total_is_estimate: true })],
    ["a dropped connection", () => "drop"],
  ];
  for (const [name, fault] of faults) {
    fixture.onList = ({ query }) => (query.has("q") ? fault() : undefined);
    const listing = await search("needle");
    expect(listing.status, name).toBe("ok");
    expect(listing.complete, name).toBe(true);
    expect(listing.search.textSearchComplete, name).toBe(false);
  }
}, 60_000);
