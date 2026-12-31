#!/usr/bin/env node
// Drive the real brain CLI against a real, disposable Hindsight server. CI does not run this.
// It proves the contract that tests/brain-fixture.mjs imitates.
//
//   PSTACK_BRAIN_TEST_URL=http://127.0.0.1:18941 node tests/brain-contract.mjs
//   PSTACK_PACKAGE_DIR=/path/to/unpacked/package PSTACK_BRAIN_TEST_URL=... node tests/brain-contract.mjs
//   KEEP=1 ... node tests/brain-contract.mjs   # keep the temporary directories
//
// The server must be a loopback address. Each run writes to a new bank named
// pstack-brain-contract-<random> and leaves it on the server.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkoutCli, createWorkspace, saveArgs } from "./brain-harness.mjs";

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
let temporary;

function serverUrl() {
  const raw = process.env.PSTACK_BRAIN_TEST_URL;
  assert.ok(raw, "set PSTACK_BRAIN_TEST_URL to a disposable Hindsight server on a loopback address");
  const url = new URL(raw);
  assert.ok(LOOPBACK.includes(url.hostname) && ["http:", "https:"].includes(url.protocol),
    "PSTACK_BRAIN_TEST_URL must name 127.0.0.1, localhost or [::1]. This script never writes to another host");
  return raw.replace(/\/+$/, "");
}

async function main() {
  const apiUrl = serverUrl();
  const bankId = `pstack-brain-contract-${randomBytes(6).toString("hex")}`;
  const cli = process.env.PSTACK_PACKAGE_DIR
    ? join(resolve(process.env.PSTACK_PACKAGE_DIR), "plugins", "pstack", "skills", "brain", "scripts", "brain.mjs")
    : checkoutCli;
  assert.ok(existsSync(cli), `no brain CLI at ${cli}`);
  temporary = mkdtempSync(join(tmpdir(), "pstack-brain-contract-"));
  console.log(`server ${apiUrl}, bank ${bankId}, CLI ${cli}`);

  const workspace = createWorkspace({ makeDir: (prefix) => mkdtempSync(join(temporary, prefix)), apiUrl, bankId, cli });
  const first = workspace.checkout({ origin: "git@github.com:Contract/First.git" });
  const second = workspace.checkout({ origin: "https://github.com/contract/second.git" });
  const server = async (path, body) => {
    const response = await fetch(`${apiUrl}/v1/default/banks/${encodeURIComponent(bankId)}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "user-agent": "pstack-brain-contract" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const ok = async (brain, args, options) => {
    const result = await brain(args, options);
    assert.equal(result.status, 0, `${args[0]} exited ${result.status}: ${result.stdout}${result.stderr}`);
    return result;
  };
  const refused = async (brain, args, code, options) => {
    const result = await brain(args, options);
    assert.deepEqual([result.status, result.json?.status], [1, code], `${args[0]}: ${result.stdout}${result.stderr}`);
    return result;
  };

  for (const checkout of [first, second]) await ok(checkout.brain, ["enable"]);
  const status = (await ok(first.brain, ["status"])).json;
  assert.deepEqual([status.status, status.records, status.server], ["ok", 0, "reachable"]);
  console.log("PASS: status reaches the server before the bank exists, and reports no record");

  const topic = { kind: "decision", topic: "contract-proof", title: "Contract proof" };
  const text = "\ufeff\r\n  Décision: keep the exact bytes ✓\r\n\ttab, emoji 🧠, trailing spaces   \r\n\n";
  const saved = (await ok(first.brain, saveArgs({ ...topic, sources: ["tests/brain-contract.mjs"] }), { input: text })).json;
  assert.equal(saved.status, "stored");
  const read = await ok(first.brain, ["get", saved.id, "--text"]);
  assert.ok(read.bytes.equals(Buffer.from(text, "utf8")), "a fresh process read other bytes than the approved text");
  const document = (await server(`/documents/${encodeURIComponent(saved.id)}`)).body;
  // Hindsight 1.3.1 returns the tags sorted. 1.1.0 returns them in another order.
  assert.deepEqual([...document.tags].sort(), ["project:first", "pstack:brain", "repo:github.com/contract/first"]);
  assert.deepEqual(document.document_metadata, {
    schema: "pstack.brain.v1",
    category: "decision",
    title: "Contract proof",
    text_sha256: createHash("sha256").update(text, "utf8").digest("hex"),
    sources: '["tests/brain-contract.mjs"]',
    provenance: "null",
    supersedes: "[]",
  });
  console.log("PASS: an approved save is stored, and a fresh process reads the exact bytes and the three tags");

  const operation = (await server(`/operations/${saved.operationId}`)).body;
  assert.equal(operation.status, "completed");
  const replay = (await ok(first.brain, saveArgs({ ...topic, sources: ["tests/brain-contract.mjs"] }), { input: text })).json;
  assert.deepEqual([replay.status, replay.alreadyStored, replay.id, replay.operationId], ["stored", true, saved.id, saved.operationId]);
  console.log("PASS: the operation is completed under the derived ID, and the same save again reports alreadyStored");

  // A document with two of the three tags is outside the strict listing.
  // Hindsight keeps operation IDs unique across banks, so each run needs a new one.
  const strayOperation = randomUUID();
  const stray = await server("/memories", {
    items: [{ content: "Not a brain record.", document_id: "stray-note", tags: ["project:first", "pstack:brain"] }],
    async: true,
    operation_id: strayOperation,
  });
  assert.equal(stray.status, 200, "the server refused the partly tagged document");
  for (let waited = 0; (await server(`/operations/${strayOperation}`)).body.status !== "completed"; waited += 250) {
    assert.ok(waited < 30000, "the stray document was not stored within 30 s");
    await new Promise((done) => setTimeout(done, 250));
  }
  let listing = (await ok(first.brain, ["list"])).json;
  assert.deepEqual([listing.complete, listing.skipped, listing.topics.length], [true, 0, 1]);
  assert.deepEqual(listing.topics[0].heads.map((head) => head.id), [saved.id]);
  assert.equal(listing.topics[0].lineage, "verified");
  const found = (await ok(first.brain, ["list", "--query", "EXACT BYTES"])).json;
  assert.deepEqual(found.topics.map((entry) => entry.topic), ["contract-proof"]);
  assert.deepEqual((await ok(first.brain, ["list", "--query", "pstack.brain.v1"])).json.topics, []);
  console.log("PASS: the strict listing shows the head, leaves out a partly tagged document, and searches the text");

  const corrected = (await ok(first.brain, saveArgs({ ...topic, supersedes: [saved.id] }), { input: "Corrected: keep the exact bytes.\n" })).json;
  assert.equal(corrected.status, "stored");
  listing = (await ok(first.brain, ["list"])).json;
  assert.deepEqual([listing.topics[0].revisions, listing.topics[0].heads.map((head) => head.id)], [2, [corrected.id]]);
  const stale = await refused(first.brain, saveArgs({ ...topic, supersedes: [saved.id] }), "conflict", { input: "A stale correction.\n" });
  assert.ok(stale.json.message.includes(corrected.id), "the conflict does not name the current head");
  console.log("PASS: an approved correction becomes the only head, and a stale correction is a conflict");

  const foreign = (await ok(second.brain, ["list"])).json;
  assert.deepEqual([foreign.complete, foreign.topics.length], [true, 0]);
  for (const args of [["get", saved.id, "--text"], ["get", corrected.id]]) {
    const result = await second.brain(args);
    assert.equal(result.status, 1);
    assert.ok(!(result.stdout + result.stderr).includes("exact bytes"), "the second project printed the first project's text");
  }
  console.log("PASS: a second project on the same bank cannot list or get the first project's record");

  workspace.configure({ writeTools: false });
  await refused(first.brain, saveArgs({ kind: "note", topic: "denied-write", title: "Denied write" }), "denied", { input: "Never stored.\n" });
  workspace.configure();
  listing = (await ok(first.brain, ["list"])).json;
  assert.deepEqual(listing.topics.map((entry) => entry.topic), ["contract-proof"]);
  assert.equal((await ok(first.brain, ["status"])).json.records, 2);
  console.log("PASS: a save with writeTools: false is denied and stores nothing");

  for (const checkout of [first, second]) assert.ok(!existsSync(join(checkout.root, "brain")), "a brain/ directory was created");
  console.log("PASS: no command created a brain/ directory");
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`FAIL: ${error.message}`);
}
if (temporary && (process.env.KEEP === "1" || failed)) console.error(`temporary directories kept at ${temporary}`);
else if (temporary) rmSync(temporary, { recursive: true, force: true });
process.exitCode = failed ? 1 : 0;
