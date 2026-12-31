#!/usr/bin/env node
// Exercise the OpenCode 2 plugin against a real opencode 2.x binary
// and a loopback stub model, with no API calls or sign-in.
// Tested against OpenCode 2.7.0 on Linux.
//
//   node tests/opencode-smoke.mjs
//   OPENCODE=/path/to/opencode node tests/opencode-smoke.mjs
//   PSTACK_PACKAGE_DIR=/path/to/unpacked/package node tests/opencode-smoke.mjs
//   KEEP=1 node tests/opencode-smoke.mjs  # keep the temp dir; a failed run always keeps it
//   PSTACK_BRAIN_TEST_URL=http://127.0.0.1:18941 node tests/opencode-smoke.mjs
//     # the brain stage writes a new bank to that disposable Hindsight server, not to the fixture
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openBrain } from "./opencode-smoke-brain.mjs";

const PROMPT = "Say DONE.";
// The first words of the routing mandate that the session hook adds to the system message.
const MANDATE = "You have pstack.";
const RESEARCH_SKILL = "pstack-empirical-research";
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const packageDir = resolve(process.env.PSTACK_PACKAGE_DIR || repoRoot);
const pluginDir = join(packageDir, "plugins", "pstack", "opencode");
const sourcePlugin = join(repoRoot, "plugins", "pstack");
// OpenCode sets OPENCODE=1 in its shell to mark the host, not to name a binary.
const rawBin = process.env.OPENCODE === "1" ? "opencode" : process.env.OPENCODE || "opencode";
const bin = /[\\/]/.test(rawBin) ? resolve(rawBin) : rawBin;
const keep = process.env.KEEP === "1";

const expectedSkillIds = readdirSync(join(sourcePlugin, "skills"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(sourcePlugin, "skills", entry.name, "SKILL.md")))
  .map((entry) => `pstack-${entry.name}`)
  .sort();

const expectedAgentIds = readdirSync(join(sourcePlugin, "agents"))
  .filter((name) => name.endsWith(".md"))
  .map((name) => {
    const text = readFileSync(join(sourcePlugin, "agents", name), "utf8");
    const match = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(text);
    assert.ok(match, `missing name in frontmatter: plugins/pstack/agents/${name}`);
    return `pstack:${match[1].trim()}`;
  })
  .sort();

function sseReply(toolCall, callId, reply) {
  const chunk = (delta, finish = null) => ({
    id: "probe",
    object: "chat.completion.chunk",
    created: 1,
    model: "probe",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const response = toolCall
    ? [
      chunk({ role: "assistant" }),
      chunk({
        tool_calls: [{
          index: 0,
          id: callId,
          type: "function",
          function: { name: toolCall.name, arguments: JSON.stringify(toolCall.input) },
        }],
      }),
      chunk({}, "tool_calls"),
    ]
    : [chunk({ role: "assistant", content: reply }), chunk({}, "stop")];
  return response
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("") + "data: [DONE]\n\n";
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("\n");
  return "";
}

function systemText(body) {
  return (body.messages ?? [])
    .filter((msg) => msg.role === "system")
    .map((msg) => messageText(msg.content))
    .join("\n");
}

function findTool(body, name) {
  for (const tool of body.tools ?? []) {
    const fn = tool.function ?? tool;
    if (fn.name === name) return fn;
  }
  return null;
}

function completionRequest(bodies, prompt) {
  const req = bodies.find(
    (body) =>
      (body.tools?.length ?? 0) > 0 &&
      (body.messages ?? []).some((msg) => msg.role === "user" && messageText(msg.content).includes(prompt)),
  );
  assert.ok(req, `no tool-bearing completion request for ${JSON.stringify(prompt)} among ${bodies.length} requests`);
  return req;
}

function assertCatalog(req, label) {
  const sys = systemText(req);
  const missingSkills = expectedSkillIds.filter((id) => !sys.includes(`<id>${id}</id>`));
  assert.deepEqual(missingSkills, [], `${label}: missing skills from OpenCode system skill catalog: ${missingSkills.join(", ")}`);

  const subagent = findTool(req, "subagent");
  assert.ok(subagent, `${label}: subagent tool missing from completion request`);
  const missingAgents = expectedAgentIds.filter((id) => !(subagent.description ?? "").includes(`- ${id}:`));
  assert.deepEqual(missingAgents, [], `${label}: missing agents from subagent tool description: ${missingAgents.join(", ")}`);
  return { sys, subagent };
}

const rawRoot = mkdtempSync(join(tmpdir(), "pstack-opencode-smoke-"));
const root = realpathSync(rawRoot);
const home = join(root, "home");
const work = join(root, "work");
const evidence = join(root, "evidence");
const configHome = join(root, "xdg", "config");
const opencodeConfigDir = join(configHome, "opencode");
const globalConfig = join(opencodeConfigDir, "opencode.json");
const modelSheet = join(opencodeConfigDir, "pstack-models.md");
for (const dir of [
  home,
  work,
  evidence,
  opencodeConfigDir,
  join(root, "xdg", "data"),
  join(root, "xdg", "cache"),
  join(root, "xdg", "state"),
]) {
  mkdirSync(dir, { recursive: true });
}

const env = {
  PATH: process.env.PATH,
  HOME: home,
  XDG_CONFIG_HOME: configHome,
  XDG_DATA_HOME: join(root, "xdg", "data"),
  XDG_CACHE_HOME: join(root, "xdg", "cache"),
  XDG_STATE_HOME: join(root, "xdg", "state"),
  NO_COLOR: "1",
  TERM: "dumb",
};

function runCommand(label, argv, { timeoutMs = 60_000, cwd = work } = {}) {
  return new Promise((resolveCmd, rejectCmd) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const saveEvidence = () => {
      writeFileSync(join(evidence, `${label}.stdout`), stdout);
      writeFileSync(join(evidence, `${label}.stderr`), stderr);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      saveEvidence();
      rejectCmd(new Error(`${label}: timeout after ${timeoutMs}ms: ${argv.join(" ")}`));
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      saveEvidence();
      rejectCmd(new Error(`${label}: failed to spawn ${argv[0]}: ${error.message}`));
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      saveEvidence();
      resolveCmd({ code, signal, stdout, stderr });
    });
  });
}

let activeLabel = "requests";
// The tool calls the stub model makes in the current run, in order. It makes the next one each
// time a request offers tools, and answers with `plannedReply` when none is left.
let plannedCalls = [];
let plannedReply = "DONE";
const requests = [];
const server = createServer((req, res) => {
  let data = "";
  req.on("data", (chunk) => (data += chunk));
  req.on("end", () => {
    if (req.method !== "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "probe", object: "model", created: 0, owned_by: "probe" }] }));
      return;
    }
    let body;
    try {
      body = JSON.parse(data);
      requests.push(body);
    } catch {
      requests.push({ raw: data });
    }
    writeFileSync(join(evidence, `${activeLabel}-requests.json`), `${JSON.stringify(requests, null, 2)}\n`);
    const made = (body?.messages ?? []).filter((message) => message.role === "tool").length;
    const toolCall = (body?.tools?.length ?? 0) > 0 ? plannedCalls[made] : undefined;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(sseReply(toolCall, `probe-call-${made}`, plannedReply));
  });
});

const runArgs = [bin, "run", "--standalone", "--auto", "--model", "probe/probe", PROMPT];

// One `opencode run` in `cwd` whose stub model makes `calls` in order and then answers `reply`.
// Returns the names of the tools the model was offered, the text of each tool result it received,
// and whether the system message held the routing mandate.
async function modelTurn(label, cwd, calls, reply = "DONE") {
  requests.length = 0;
  activeLabel = label;
  plannedCalls = calls;
  plannedReply = reply;
  const run = await runCommand(label, runArgs, { cwd });
  plannedCalls = [];
  plannedReply = "DONE";
  assert.equal(run.code, 0, `${label} run failed (exit ${run.code}):\n${run.stdout}\n${run.stderr}`);
  assert.ok(run.stdout.includes(reply), `${label} run did not print the stub reply ${JSON.stringify(reply)}:\n${run.stdout}`);
  const last = requests.findLast((body) => (body.tools?.length ?? 0) > 0);
  assert.ok(last, `${label}: no tool-bearing completion request among ${requests.length} requests`);
  return {
    offered: last.tools.map((tool) => (tool.function ?? tool).name),
    results: last.messages.filter((message) => message.role === "tool").map((message) => messageText(message.content)),
    routed: systemText(last).includes(MANDATE),
  };
}

let failed = false;
let brain;
try {
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const { port } = server.address();

  writeFileSync(
    globalConfig,
    `${JSON.stringify({
      plugins: [packageDir],
      providers: {
        probe: {
          package: "@opencode/ai/providers/openai-compatible",
          name: "Probe",
          settings: { baseURL: `http://127.0.0.1:${port}/v1` },
          models: { probe: { name: "Probe" } },
        },
      },
    }, null, 2)}\n`,
  );

  // 1. Version check (must be OpenCode 2.x).
  const ver = await runCommand("version", [bin, "--version"], { timeoutMs: 15_000 });
  assert.equal(ver.code, 0, `opencode --version failed: ${ver.stderr}`);
  const version = /\d+\.\d+\.\d+[\w.-]*/.exec(ver.stdout)?.[0];
  assert.ok(version, `unexpected --version output: ${JSON.stringify(ver.stdout)}`);
  assert.ok(version.startsWith("2."), `expected OpenCode 2.x, got ${version} (${bin})`);
  console.log(`opencode ${version} (${bin})`);

  // The Hindsight configuration exists from here on, so the runs below would reach the server if
  // ordinary startup or an unrelated turn made a Brain call.
  brain = await openBrain(home);

  // 2. Live run with plugin enabled: mandate in system message + every skill & agent + reply text.
  activeLabel = "enabled";
  const run1 = await runCommand("enabled", runArgs);
  assert.equal(run1.code, 0, `enabled run failed (exit ${run1.code}):\n${run1.stdout}\n${run1.stderr}`);
  assert.ok(run1.stdout.includes("DONE"), `enabled run did not print stub reply DONE:\n${run1.stdout}`);
  const req1 = completionRequest(requests, PROMPT);
  const { sys: sys1, subagent } = assertCatalog(req1, "enabled");
  assert.ok(sys1.includes(MANDATE), "routing mandate missing from enabled system message");
  assert.ok(sys1.includes("references/opencode-tools.md"), "mapping pointer missing from enabled system message");

  // 3. subagent tool schema matches opencode-tools.md's documented contract.
  const props = subagent.parameters?.properties ?? {};
  for (const name of ["agent", "description", "prompt", "model", "sessionID"]) {
    assert.ok(Object.hasOwn(props, name), `subagent tool missing expected parameter: ${name}`);
  }
  assert.match(props.model?.description ?? "", /providerID\/modelID#variant/, "subagent.model description no longer documents providerID/modelID#variant");
  for (const absent of ["run_in_background", "readonly", "directory"]) {
    assert.ok(!Object.hasOwn(props, absent), `subagent tool unexpectedly gained Claude-only parameter: ${absent}`);
  }
  console.log(`PASS: package export loaded, mandate + ${expectedSkillIds.length} skills + ${expectedAgentIds.length} agents + subagent schema verified`);

  // 4. Session listing (JSON) matches the run directory.
  const list = await runCommand("session-list", [bin, "session", "list", "--standalone", "--format", "json"]);
  assert.equal(list.code, 0, `session list failed: ${list.stderr}`);
  const sessions = JSON.parse(list.stdout);
  assert.ok(Array.isArray(sessions) && sessions.length >= 1, `expected >=1 session, got: ${list.stdout}`);
  const session = sessions.find((entry) => entry.directory === work);
  assert.ok(session, `no session for ${work} in: ${list.stdout}`);
  assert.equal(typeof session.id, "string");
  assert.equal(typeof session.updated, "number");

  // 5. Session export returns matching metadata and exported conversation turns.
  const exported = await runCommand("session-export", [bin, "session", "export", "--standalone", session.id]);
  assert.equal(exported.code, 0, `session export failed: ${exported.stderr}`);
  const exportedJson = JSON.parse(exported.stdout);
  assert.equal(exportedJson.info?.id, session.id, "exported session info.id mismatch");
  assert.equal(exportedJson.info?.location?.directory, work, "exported session info.location.directory mismatch");
  const exportedText = JSON.stringify(exportedJson.messages ?? exportedJson);
  assert.ok(exportedText.includes(PROMPT), "exported session missing user prompt");
  assert.ok(exportedText.includes("DONE"), "exported session missing assistant reply");
  console.log(`PASS: session list + export metadata and conversation verified (${session.id})`);

  // 6. Models listing and `session hook: off` on the manifest-free directory.
  const models = await runCommand("models", [bin, "models", "--standalone"]);
  assert.equal(models.code, 0, `models command failed: ${models.stderr}`);
  assert.ok(models.stdout.includes("probe/probe"), `expected probe/probe in models output:\n${models.stdout}`);

  requests.length = 0;
  activeLabel = "hook-off";
  const config = JSON.parse(readFileSync(globalConfig, "utf8"));
  writeFileSync(globalConfig, JSON.stringify({ ...config, plugins: [pluginDir] }));
  writeFileSync(modelSheet, "session hook: off\n");
  const skillPrompt = `@${RESEARCH_SKILL} ${PROMPT}`;
  plannedCalls = [{ name: "skill", input: { id: RESEARCH_SKILL } }];
  const run2 = await runCommand("hook-off", [...runArgs.slice(0, -1), skillPrompt]);
  plannedCalls = [];
  assert.equal(run2.code, 0, `hook-off run failed (exit ${run2.code}):\n${run2.stdout}\n${run2.stderr}`);
  assert.ok(run2.stdout.includes("DONE"), `hook-off run did not print stub reply DONE:\n${run2.stdout}`);
  const req2 = completionRequest(requests, PROMPT);
  const { sys: sys2 } = assertCatalog(req2, "hook-off");
  assert.ok(!sys2.includes(MANDATE), "routing mandate leaked when session hook: off is set");
  const skillLoaded = requests.some((request) => request.messages?.some(
    (message) => message.role === "tool" && messageText(message.content).includes("# Empirical research"),
  ));
  assert.ok(skillLoaded, "skill tool did not return the empirical-research instructions");
  console.log("PASS: local index, models list, and explicit empirical-research invocation with routing off verified");

  // Brain: the native tools against a Hindsight server on loopback, with routing on as in a normal
  // session. The stage returns one sentence for each thing it proved or had to skip.
  writeFileSync(modelSheet, "");
  const { proved, skipped } = await brain.stage({ packageDir, root, work, env, evidence, runCommand, modelTurn });
  for (const claim of proved) console.log(`PASS: brain: ${claim}`);
  for (const claim of skipped) console.log(`SKIP: brain: ${claim}`);

  // A project can turn off the whole plugin with the documented ID switch.
  requests.length = 0;
  activeLabel = "plugin-off";
  writeFileSync(modelSheet, "");
  writeFileSync(join(work, "opencode.json"), JSON.stringify({ plugins: ["-pstack"] }));
  const run3 = await runCommand("plugin-off", runArgs);
  assert.equal(run3.code, 0, `plugin-off run failed (exit ${run3.code}):\n${run3.stdout}\n${run3.stderr}`);
  const req3 = completionRequest(requests, PROMPT);
  const sys3 = systemText(req3);
  assert.ok(!sys3.includes(MANDATE), "routing mandate leaked when -pstack is set");
  assert.deepEqual(expectedSkillIds.filter((id) => sys3.includes(`<id>${id}</id>`)), [], "bundled skills remained after -pstack");
  const agentList = findTool(req3, "subagent")?.description ?? "";
  assert.deepEqual(expectedAgentIds.filter((id) => agentList.includes(`- ${id}:`)), [], "bundled agents remained after -pstack");
  console.log("PASS: project -pstack disabled routing, skills, and agents");
} catch (error) {
  failed = true;
  console.error(`FAIL: ${error.message}`);
  console.error(`Kept temp dir (evidence in ${evidence}): ${root}`);
  process.exitCode = 1;
} finally {
  await brain?.close();
  server.close();
  if (!failed && !keep) {
    rmSync(root, { recursive: true, force: true });
  } else if (!failed && keep) {
    console.log(`Kept temp dir (evidence in ${evidence}): ${root}`);
  }
}
