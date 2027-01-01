// The Brainmaxxing stage of the OpenCode smoke: the real opencode binary, the stub model, the
// packaged brain CLI, and a Hindsight server on loopback. The server is the in-process fixture.
// When PSTACK_BRAIN_TEST_URL names a loopback URL, the stage uses that disposable Hindsight
// server instead, and skips the checks that need the fixture's request log or fault switches.
//
// The stub model makes the tool calls that the stage scripts. So the stage proves what the tools,
// the permission rules and the store do with a call. It cannot prove that a real model asks for
// approval before it saves, and it makes no such claim.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { startFixture } from "./brain-fixture.mjs";
import { runCli } from "./brain-harness.mjs";

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
const RETAIN = /\/memories$/;

async function openServer() {
  const named = process.env.PSTACK_BRAIN_TEST_URL;
  if (!named) {
    const fixture = await startFixture();
    return { url: fixture.url, fixture, close: () => fixture.close() };
  }
  assert.ok(LOOPBACK.includes(new URL(named).hostname), "PSTACK_BRAIN_TEST_URL must name a server on loopback");
  return { url: named, fixture: undefined, close: () => {} };
}

// An address on loopback that refuses connections.
async function closedUrl() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return `http://127.0.0.1:${port}`;
}

// Starts the server and writes the operator's Hindsight configuration into the smoke's home.
// `stage` runs the brain stage and returns { proved, skipped }: one sentence for each thing it
// proved, and one for each check it could not run on this server.
export async function openBrain(home) {
  const server = await openServer();
  const bankId = `pstack-smoke-${randomUUID()}`;
  const configure = (apiUrl) => {
    mkdirSync(join(home, ".hindsight"), { recursive: true });
    writeFileSync(join(home, ".hindsight", "coding-agent.json"), JSON.stringify({ serverMode: "self-hosted", apiUrl, bankId }));
  };
  configure(server.url);
  return { close: server.close, stage: (host) => stage({ ...host, fixture: server.fixture, bankId, configure }) };
}

async function stage({ packageDir, root, work, env, evidence, runCommand, modelTurn, fixture, bankId, configure }) {
  const cli = join(packageDir, "plugins", "pstack", "skills", "brain", "scripts", "brain.mjs");
  const second = join(root, "work-second");
  // A marker no other text holds, so a check can tell whether a tool result carries the note.
  const marker = `smoke-${randomUUID()}`;
  const text = `\r\n  Décision ✓ ${marker}\r\n\tRun the smoke test before a release. 🧠  \r\n\n`;
  const note = { kind: "decision", topic: "release-gate", title: "Release gate", text, sources: ["tests/opencode-smoke.mjs"] };
  const save = (input) => ({ name: "pstack_brain_save", input });
  const get = (id) => ({ name: "pstack_brain_get", input: { id } });
  const list = { name: "pstack_brain_list", input: {} };
  const status = { name: "pstack_brain_status", input: {} };
  const proved = [];
  const skipped = [];

  // The operator's CLI in a fresh process.
  const brain = async (label, cwd, args) => {
    const result = await runCli(cli, args, { cwd, env });
    writeFileSync(join(evidence, `${label}.stdout`), result.bytes);
    writeFileSync(join(evidence, `${label}.stderr`), result.stderr);
    return result;
  };
  // A Git checkout without a Brain setting, where Brain is on by default.
  const addCheckout = async (label, directory, origin) => {
    mkdirSync(directory, { recursive: true });
    for (const args of [["init", "-q"], ["remote", "add", "origin", origin]]) {
      const git = await runCommand(`${label}-git-${args[0]}`, ["git", ...args], { cwd: directory });
      assert.equal(git.code, 0, git.stderr);
    }
  };
  // One OpenCode run whose model makes `calls`. Returns the parsed answer of each brain tool.
  const answers = async (label, cwd, calls, reply) => {
    const { results, routed } = await modelTurn(label, cwd, calls, reply);
    assert.ok(routed, `${label}: the turn ran without the routing mandate`);
    assert.equal(results.length, calls.length, `${label}: expected ${calls.length} tool results, got: ${JSON.stringify(results)}`);
    return results.map((result) => JSON.parse(result));
  };
  const records = async (label, cwd) => {
    const status = await brain(label, cwd, ["status"]);
    assert.equal(status.status, 0, status.stdout + status.stderr);
    return status.json.records;
  };

  // Idle turn. The model answers without a tool call. Neither OpenCode nor the plugin makes a
  // Brain request by itself, although Brain is on.
  if (fixture) assert.deepEqual(fixture.requests, [], "an earlier stage contacted the Hindsight server");
  const repo = "github.com/pstack-smoke/first";
  await addCheckout("brain-first", work, "git@github.com:pstack-smoke/First.git");
  await answers("brain-idle", work, []);
  if (fixture) assert.deepEqual(fixture.requests, [], "a turn without a brain tool call contacted the Hindsight server");
  assert.equal(await records("brain-idle-status", work), 0, "an idle turn left a record");
  proved.push(fixture ? "an idle turn sent no request to the Hindsight server" : "an idle turn left no record");

  // Proposal-only turn. The model does what a proposing workflow does: it loads the packaged Brain
  // Plan instructions, reads the status and the list, answers with a proposal as plain text, and
  // calls no save. The instructions that reach the model hold the approval rule, the reads reach
  // the server, no retain request is sent, and the project still has no record.
  const received = fixture?.requests.length;
  const proposal = "PROPOSAL: save the decision Release gate under the topic release-gate. Approve it to save.";
  const turn = await modelTurn("brain-proposal", work, [{ name: "skill", input: { id: "pstack-brain-plan" } }, status, list], proposal);
  assert.ok(turn.routed, "brain-proposal: the turn ran without the routing mandate");
  assert.equal(turn.results.length, 3, `brain-proposal: expected 3 tool results, got: ${JSON.stringify(turn.results)}`);
  for (const rule of ["Invoking this skill alone does not save the plan.", "only after the user approves that exact plan"]) {
    assert.ok(turn.results[0].includes(rule), `the Brain Plan instructions that reached the model lack the rule: ${rule}`);
  }
  const [seen, empty] = turn.results.slice(1).map((result) => JSON.parse(result));
  assert.deepEqual([seen.status, seen.repo, seen.records], ["ok", repo, 0], JSON.stringify(seen));
  assert.deepEqual([empty.status, empty.topics], ["ok", []], JSON.stringify(empty));
  if (fixture) {
    assert.ok(fixture.requests.length > received, "the status and list calls did not reach the Hindsight server");
    assert.equal(fixture.count("POST", RETAIN), 0, "a proposal-only turn sent a retain request");
  }
  assert.equal(await records("brain-proposal-status", work), 0, "a proposal that nobody approved became a record");
  proved.push(`a proposal-only turn (the Brain Plan instructions with their approval rule, status, list, then the proposal as text) read from the server${fixture ? ", sent no retain request" : ""} and left no record`);

  // A save call stores the exact text, and a fresh CLI process prints it.
  const [saved] = await answers("brain-save", work, [save(note)]);
  assert.equal(saved.status, "stored", JSON.stringify(saved));
  const printed = await brain("brain-save-read", work, ["get", saved.id, "--text"]);
  assert.equal(printed.status, 0, printed.stderr);
  assert.ok(printed.bytes.equals(Buffer.from(text, "utf8")), "a fresh CLI process did not print the exact saved text");

  // A fresh OpenCode session reads the exact document.
  const [read] = await answers("brain-read", work, [get(saved.id)]);
  assert.equal(read.status, "ok", JSON.stringify(read));
  assert.equal(read.record.text, text, "a fresh session did not read the exact saved text");
  proved.push("a save call stored the exact text, and a fresh CLI process and a fresh session read it back");

  // A second project on the same bank cannot list or read it.
  await addCheckout("brain-second", second, "https://github.com/pstack-smoke/second.git");
  const [foreignList, foreignGet] = await answers("brain-second", second, [list, get(saved.id)]);
  assert.deepEqual([foreignList.status, foreignList.topics], ["ok", []], JSON.stringify(foreignList));
  assert.equal(foreignGet.status, "invalid", JSON.stringify(foreignGet));
  assert.ok(!JSON.stringify([foreignList, foreignGet]).includes(marker), "the second project read the first project's note");
  proved.push("a second project on the same bank listed no topic and could not read the record");

  // A correction replaces the head.
  const corrected = { ...note, text: `${text}Corrected.\n`, supersedes: [saved.id] };
  const [correction, listed] = await answers("brain-correct", work, [save(corrected), list]);
  assert.equal(correction.status, "stored", JSON.stringify(correction));
  assert.notEqual(correction.id, saved.id);
  assert.deepEqual(
    listed.topics.map((topic) => [topic.kind, topic.topic, topic.revisions, topic.heads.map((head) => head.id)]),
    [["decision", "release-gate", 2, [correction.id]]],
  );
  proved.push("a correction replaced the head of its topic");

  // A save whose acknowledgement was lost is pending, and the same save after a restart finds it.
  if (fixture) {
    const retry = { ...note, topic: "lost-acknowledgement", title: "Lost acknowledgement" };
    const before = fixture.operations(bankId).length;
    fixture.switches.loseAcknowledgement = true;
    const [lost] = await answers("brain-retry-lost", work, [save(retry)]);
    fixture.switches.loseAcknowledgement = false;
    assert.equal(lost.status, "pending", JSON.stringify(lost));
    const [again] = await answers("brain-retry-again", work, [save(retry)]);
    assert.deepEqual([again.status, again.id], ["stored", lost.id], JSON.stringify(again));
    assert.equal(fixture.operations(bankId).length, before + 1, "the retried save was accepted more than once");
    proved.push("a save whose acknowledgement was lost answered pending, and the same save in a new run found it stored once");
  } else {
    skipped.push("the retry after a lost acknowledgement, which needs the fault switch of the fixture");
  }

  // A project rule that denies the write permission stops a save before the server. A rule for
  // every resource hides the tool from the model. A rule for this repository leaves the tool
  // visible, and OpenCode refuses the call when the tool asks for the permission.
  const stored = await records("brain-deny-before", work);
  const retained = fixture?.count("POST", RETAIN);
  for (const [label, resource, visible] of [["brain-deny-all", "*", false], ["brain-deny-repository", repo, true]]) {
    writeFileSync(join(work, "opencode.json"), JSON.stringify({ permissions: [{ action: "pstack_brain_write", resource, effect: "deny" }] }));
    const denied = await modelTurn(label, work, [save({ ...note, topic: "denied", title: "Denied" })]);
    assert.equal(denied.offered.includes("pstack_brain_save"), visible, `${label}: the save tool was offered: ${!visible}`);
    assert.ok(denied.offered.includes("pstack_brain_get"), `${label}: a write denial hid a read tool`);
    assert.equal(denied.results.length, 1, `${label}: the model's save call got no result`);
    if (visible) assert.match(denied.results[0], /permission/i, `${label}: the refusal did not come from the permission rule`);
  }
  rmSync(join(work, "opencode.json"));
  assert.equal(fixture?.count("POST", RETAIN), retained, "a denied save reached the Hindsight server");
  assert.equal(await records("brain-deny-after", work), stored, "a denied save became a record");
  proved.push(`a write denial, for every resource and for this repository alone,${fixture ? " sent no retain request and" : ""} left no new record`);

  // The operator's `disable` ends a call before the server, and `enable` allows it again.
  const contacted = fixture?.requests.length;
  for (const [command, expected] of [["disable", "disabled"], ["enable", "ok"]]) {
    const changed = await brain(`brain-${command}`, work, [command]);
    assert.equal(changed.status, 0, changed.stdout + changed.stderr);
    if (fixture) assert.equal(fixture.requests.length, contacted, `${command} contacted the Hindsight server`);
    const [answer] = await answers(`brain-${command}-list`, work, [list]);
    assert.equal(answer.status, expected, JSON.stringify(answer));
  }
  proved.push("Brain was on without a command, disable turned it off, and enable turned it on again");

  // A server that cannot be reached is an answer for the model, and the turn still ends.
  configure(await closedUrl());
  const [unreachable] = await answers("brain-unavailable", work, [list]);
  assert.equal(unreachable.status, "unavailable", JSON.stringify(unreachable));
  proved.push("a server that cannot be reached was an answer for the model, and the turn ended");

  for (const directory of [work, second]) assert.ok(!existsSync(join(directory, "brain")), `a brain/ directory exists in ${directory}`);
  proved.push("no brain/ directory exists in either checkout");
  return { proved, skipped };
}
