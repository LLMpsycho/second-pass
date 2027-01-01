import { describe, test, expect, onTestFinished } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { brainTools } from "../plugins/pstack/opencode/brain-tools.js";
import plugin from "../plugins/pstack/opencode/index.js";
import { fileURLToPath } from "node:url";
import { noteSkills } from "../tools/generate.mjs";
import { openCodeModelNamesSection, validateOpenCodePackage } from "../tools/harnesses/opencode.mjs";
import { roleSkills } from "../tools/harnesses/shared.mjs";
import { loadModels } from "../tools/models.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";
import { ORIGIN, enabledCheckout, git } from "./brain-harness.mjs";
import { sheetCasesFor, writeSheet } from "./session-hook-sheets.mjs";
import { scratch } from "./scratch.mjs";

// OpenCode 2.3.2's agent editor: update creates a missing agent as primary, with
// allow-all permissions, then applies the change. opencode.json applies after
// plugins, so the editor a plugin sees holds only built-in and earlier plugins' agents.
function agentEditor(agents) {
  return {
    get: (id) => agents.get(id),
    update: (id, change) => {
      const agent = agents.get(id) ?? { id, name: id, mode: "primary", hidden: false, permissions: [{ action: "*", resource: "*", effect: "allow" }] };
      change(agent);
      agents.set(id, agent);
    },
  };
}

// `overrides` replaces a domain of the context, such as a missing or a failing tool registry.
async function setup(skills = new Map(), agents = new Map(), overrides = {}) {
  let context;
  const tools = new Map();
  const toolHooks = [];
  await plugin.setup({
    skill: {
      transform: async (apply) => apply({ get: (id) => skills.get(id), add: (skill) => skills.set(skill.id, skill) }),
      list: async () => ({ data: [...skills.values()] }),
    },
    agent: { transform: async (apply) => apply(agentEditor(agents)) },
    tool: {
      transform: async (apply) => apply({ add: (tool) => tools.set(tool.name, tool) }),
      hook: async (name) => { toolHooks.push(name); },
    },
    session: {
      hook: async (_name, callback) => { context = callback; },
      get: async ({ sessionID }) => sessionID === "child" ? { parentID: "root" } : {},
    },
    ...overrides,
  });
  return { skills, agents, context, tools, toolHooks };
}

const NOTE = { kind: "note", topic: "release-gate", title: "Release gate", text: "Run the smoke test before a release.\n" };
const EVERY_BRAIN_TOOL = [
  ["pstack_brain_status", {}],
  ["pstack_brain_list", {}],
  ["pstack_brain_get", { id: "pstack.brain.v1.unknown" }],
  ["pstack_brain_save", NOTE],
];

// The brain tools on a fake OpenCode context, with a fixture Hindsight server and an operator
// home that holds one enabled checkout of Acme/Widgets. `sessions` maps a session ID to what
// OpenCode returns for it. `asked` holds each permission request, and how many HTTP requests the
// server had received when the request was made. `hooks.whileAsking` runs while a permission
// request waits for its answer, and what it throws is the answer.
async function brainSetup({ location } = {}) {
  const { fixture, workspace, root } = await enabledCheckout({ makeDir: scratch, onFinish: onTestFinished });
  const sessions = new Map([["widgets", { location: { directory: root } }]]);
  const asked = [];
  const hooks = { whileAsking: undefined };
  const tools = brainTools({
    location,
    session: { get: async ({ sessionID }) => sessions.get(sessionID) },
    permission: {
      assert: async (request) => {
        asked.push({ ...request, requestsBefore: fixture.requests.length });
        await hooks.whileAsking?.();
      },
    },
  }, { readEnv: workspace.readEnv, home: workspace.home });
  const call = async (name, input, sessionID = "widgets", signal = new AbortController().signal) => {
    const tool = tools.find((entry) => entry.name === name);
    const result = await tool.execute(input, { sessionID, agent: "build", messageID: "msg_1", id: "call_1", signal });
    const answer = JSON.parse(result.content);
    expect(result.metadata).toEqual({ status: answer.status });
    return answer;
  };
  // Another checkout under the same operator home, with its own session. Returns its root.
  const addCheckout = async (sessionID, origin, { enable = true } = {}) => {
    const checkout = workspace.checkout({ origin });
    if (enable) expect((await checkout.brain(["enable"])).status).toBe(0);
    sessions.set(sessionID, { location: { directory: checkout.root } });
    return checkout.root;
  };
  return { fixture, workspace, root, sessions, asked, hooks, call, addCheckout };
}

// Calls every brain tool once in a session. Before each call `restore` puts the checkout into
// the state that the permission request names, which is `repo`. `change` alters that state while
// the request waits. Every call must answer `status`, and the server must receive nothing.
async function changeWhileAsking({ fixture, asked, hooks, call }, sessionID, { restore, change, repo, status }) {
  hooks.whileAsking = change;
  for (const [name, input] of EVERY_BRAIN_TOOL) {
    await restore();
    const before = asked.length;
    expect(await call(name, input, sessionID)).toMatchObject({ status });
    expect(asked.slice(before).map((request) => request.resources)).toEqual([[repo]]);
  }
  expect(fixture.requests).toEqual([]);
}

test("registers the four brain tools as direct tools with a read and a write permission", async () => {
  const { tools } = await setup();
  expect([...tools.values()].map((tool) => [tool.name, tool.options, tool.input.required ?? []])).toEqual([
    ["pstack_brain_status", { codemode: false, permission: "pstack_brain_read" }, []],
    ["pstack_brain_list", { codemode: false, permission: "pstack_brain_read" }, []],
    ["pstack_brain_get", { codemode: false, permission: "pstack_brain_read" }, ["id"]],
    ["pstack_brain_save", { codemode: false, permission: "pstack_brain_write" }, ["kind", "topic", "title", "text"]],
  ]);
  for (const tool of tools.values()) expect(tool.input).toMatchObject({ type: "object", additionalProperties: false });
});

test("registers no tool hook, so no edit refreshes a vault", async () => {
  expect((await setup()).toolHooks).toEqual([]);
});

test.each([
  ["has no tool registry", undefined],
  ["rejects the brain tools", { transform: async () => { throw new Error("registry closed"); } }],
])("keeps skills, routing and agents when OpenCode %s", async (_, tool) => {
  const { skills, agents, context } = await setup(new Map(), new Map(), { tool });
  expect(skills.has("pstack-poteto-mode")).toBe(true);
  expect(typeof context).toBe("function");
  expect(agents.get("pstack:poteto-agent").mode).toBe("subagent");
});

test("resolves the checkout at each call, so two sessions get two projects from one tool", async () => {
  const { call, addCheckout } = await brainSetup();
  await addCheckout("gadgets", "https://github.com/Acme/Gadgets");
  expect(await call("pstack_brain_status", {})).toMatchObject({ status: "ok", repo: "github.com/acme/widgets", project: "widgets" });
  expect(await call("pstack_brain_status", {}, "gadgets")).toMatchObject({ status: "ok", repo: "github.com/acme/gadgets", project: "gadgets" });
}, 30_000);

test("refuses a remote workspace without a permission request or an HTTP request", async () => {
  const { fixture, root, sessions, asked, call } = await brainSetup();
  sessions.set("remote", { location: { directory: root, workspaceID: "wrk_1" } });
  for (const [name, input] of EVERY_BRAIN_TOOL) expect(await call(name, input, "remote")).toMatchObject({ status: "denied" });
  expect(asked).toEqual([]);
  expect(fixture.requests).toEqual([]);

  // The plugin itself can run for a remote workspace, whatever the session reports.
  const hosted = await brainSetup({ location: { directory: root, workspaceID: "wrk_1" } });
  expect(await hosted.call("pstack_brain_status", {})).toMatchObject({ status: "denied" });
  expect(hosted.asked).toEqual([]);
  expect(hosted.fixture.requests).toEqual([]);
}, 30_000);

test("reports a checkout that the operator turned off as disabled, without a permission request or an HTTP request", async () => {
  const { fixture, workspace, asked, call, addCheckout } = await brainSetup();
  const plain = await addCheckout("plain", "https://github.com/Acme/Plain", { enable: false });
  expect((await workspace.brainIn(plain)(["disable"])).status).toBe(0);
  for (const [name, input] of EVERY_BRAIN_TOOL) expect(await call(name, input, "plain")).toMatchObject({ status: "disabled" });
  expect(asked).toEqual([]);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("a checkout that nobody enabled asks for the permission and works, and asks nothing when Hindsight is not configured", async () => {
  const { fixture, workspace, asked, call, addCheckout } = await brainSetup();
  const root = await addCheckout("plain", "https://github.com/Acme/Plain", { enable: false });
  expect(await call("pstack_brain_status", {}, "plain")).toMatchObject({ status: "ok", enabledBy: "default", repo: "github.com/acme/plain" });
  expect(asked.map((request) => request.resources)).toEqual([["github.com/acme/plain"]]);

  asked.length = 0;
  fixture.requests.length = 0;
  rmSync(workspace.env.HINDSIGHT_CONFIG);
  for (const [name, input] of EVERY_BRAIN_TOOL) expect(await call(name, input, "plain")).toMatchObject({ status: "disabled" });
  expect(asked).toEqual([]);
  expect(fixture.requests).toEqual([]);
  expect(existsSync(workspace.settingsFile(root))).toBe(false);
}, 30_000);

test("refuses a checkout that nobody enabled when its origin changes while the permission request waits", async () => {
  const setup = await brainSetup();
  const root = await setup.addCheckout("plain", "https://github.com/Acme/Plain", { enable: false });
  const pointAt = (name) => async () => { git(root, setup.workspace.env, "remote", "set-url", "origin", `https://github.com/Acme/${name}`); };
  await changeWhileAsking(setup, "plain", { restore: pointAt("Plain"), change: pointAt("Widgets"), repo: "github.com/acme/plain", status: "denied" });
}, 30_000);

test("asks for the read or the write permission on the repository before the first HTTP request of a call", async () => {
  const { fixture, asked, call } = await brainSetup();
  const repo = "github.com/acme/widgets";
  const saved = await call("pstack_brain_save", NOTE);
  expect(asked).toMatchObject([{ action: "pstack_brain_write", resources: [repo], save: [repo], requestsBefore: 0 }]);
  for (const [name, input] of [["pstack_brain_status", {}], ["pstack_brain_list", { query: "smoke" }], ["pstack_brain_get", { id: saved.id }]]) {
    const before = fixture.requests.length;
    expect(await call(name, input)).toMatchObject({ status: "ok" });
    expect(asked.at(-1)).toMatchObject({
      sessionID: "widgets", agent: "build", action: "pstack_brain_read", resources: [repo], save: [repo], requestsBefore: before,
    });
    expect(fixture.requests.length).toBeGreaterThan(before);
  }
  expect(asked).toHaveLength(4);
}, 30_000);

test("a refused permission ends the call with that refusal, and nothing reaches the server", async () => {
  const refusal = new Error("The user rejected this permission request.");
  const { fixture, hooks, call } = await brainSetup();
  hooks.whileAsking = () => { throw refusal; };
  for (const [name, input] of EVERY_BRAIN_TOOL) await expect(call(name, input)).rejects.toBe(refusal);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("refuses a checkout that is bound to another repository while the permission request waits", async () => {
  const setup = await brainSetup();
  const local = setup.workspace.checkout();
  setup.sessions.set("local", { location: { directory: local.root } });
  const bind = (repo) => async () => expect((await local.brain(["enable", "--repo", repo])).status).toBe(0);
  await changeWhileAsking(setup, "local", { restore: bind("local/one"), change: bind("local/two"), repo: "local/one", status: "denied" });
}, 30_000);

test("refuses a session directory that leads to another checkout after the permission request", async () => {
  const setup = await brainSetup();
  const link = join(scratch("pstack-opencode-link-"), "session");
  const pointAt = (target) => async () => {
    rmSync(link, { force: true });
    symlinkSync(target, link);
  };
  setup.sessions.set("linked", { location: { directory: link } });
  const approved = { restore: pointAt(setup.root), repo: "github.com/acme/widgets", status: "denied" };
  const gadgets = await setup.addCheckout("gadgets", "https://github.com/Acme/Gadgets");
  await changeWhileAsking(setup, "linked", { ...approved, change: pointAt(gadgets) });
  // Another clone of the approved repository is not the approved checkout either.
  const clone = await setup.addCheckout("clone", ORIGIN);
  await changeWhileAsking(setup, "linked", { ...approved, change: pointAt(clone) });
}, 30_000);

test("answers disabled when the operator disables the checkout while the permission request waits", async () => {
  const setup = await brainSetup();
  const brain = setup.workspace.brainIn(setup.root);
  const run = (command) => async () => expect((await brain([command])).status).toBe(0);
  await changeWhileAsking(setup, "widgets", { restore: run("enable"), change: run("disable"), repo: "github.com/acme/widgets", status: "disabled" });
}, 30_000);

test("a save stores the exact text, and another session of the same project reads it back", async () => {
  const { fixture, workspace, root, sessions, call, addCheckout } = await brainSetup();
  sessions.set("later", { location: { directory: root } });
  await addCheckout("gadgets", "https://github.com/Acme/Gadgets");
  const text = "\r\n  Décision: run the smoke test ✓\r\n\tsecond line 🧠  \r\n\n";
  const saved = await call("pstack_brain_save", { ...NOTE, kind: "decision", text, sources: ["tests/opencode-smoke.mjs"] });
  expect(saved).toMatchObject({ status: "stored", attempt: 1 });
  expect(fixture.document(workspace.bankId, saved.id).original_text).toBe(text);

  expect((await call("pstack_brain_get", { id: saved.id }, "later")).record).toMatchObject({
    id: saved.id, kind: "decision", topic: "release-gate", title: "Release gate", text, sources: ["tests/opencode-smoke.mjs"],
  });
  expect(await call("pstack_brain_list", {}, "later")).toMatchObject({ topics: [{ topic: "release-gate", heads: [{ id: saved.id }] }] });
  expect(await call("pstack_brain_get", { id: saved.id }, "gadgets")).toMatchObject({ status: "invalid" });
  expect(await call("pstack_brain_list", {}, "gadgets")).toMatchObject({ status: "ok", topics: [] });
  expect(existsSync(join(root, "brain"))).toBe(false);
}, 30_000);

test("a cancelled call and a server that cannot be reached are results, not exceptions", async () => {
  const { fixture, call } = await brainSetup();
  const stopped = new AbortController();
  stopped.abort();
  expect(await call("pstack_brain_list", {}, "widgets", stopped.signal)).toMatchObject({ status: "unavailable" });
  expect(fixture.requests).toEqual([]);
  await fixture.close();
  expect(await call("pstack_brain_save", NOTE)).toMatchObject({ status: "unavailable" });
}, 30_000);

test("an unexpected failure of the store is a result that names only the error class", async () => {
  const { workspace, root } = await brainSetup();
  // The variable `failing` breaks once `broken` says so.
  const failingAt = (failing, broken = () => true) => {
    const asked = [];
    const tools = brainTools({
      session: { get: async () => ({ location: { directory: root } }) },
      permission: { assert: async (request) => asked.push(request) },
    }, {
      home: workspace.home,
      readEnv: (name) => {
        if (name === failing && broken(asked)) throw new RangeError("token-value-123");
        return workspace.readEnv(name);
      },
    });
    const call = async (name, input) => {
      const tool = tools.find((entry) => entry.name === name);
      const result = await tool.execute(input, { sessionID: "widgets", agent: "build", messageID: "msg_1", id: "call_1", signal: new AbortController().signal });
      return JSON.parse(result.content);
    };
    return { asked, call };
  };
  const unexpected = { status: "unavailable", message: "Unexpected failure (RangeError)." };

  // Before the permission request: the setting and the Hindsight configuration are local reads.
  for (const variable of ["XDG_CONFIG_HOME", "HINDSIGHT_CONFIG"]) {
    const early = failingAt(variable);
    for (const [name, input] of EVERY_BRAIN_TOOL) expect(await early.call(name, input)).toEqual(unexpected);
    expect(early.asked).toEqual([]);
  }

  // After it: the store reads both again.
  let answered = 0;
  const late = failingAt("HINDSIGHT_CONFIG", (asked) => asked.length > answered);
  expect(await late.call("pstack_brain_list", {})).toEqual(unexpected);
  answered = 1;
  expect(await late.call("pstack_brain_save", NOTE)).toEqual(unexpected);
  expect(late.asked).toHaveLength(2);
}, 30_000);

test("registers each bundled agent as a subagent under its Claude Code name", async () => {
  const { agents } = await setup();
  const agentFiles = readdirSync(new URL("../plugins/pstack/agents/", import.meta.url)).filter((name) => name.endsWith(".md"));
  expect([...agents.keys()].sort()).toEqual(agentFiles.map((name) => `pstack:${name.slice(0, -3)}`).sort());
  const agent = agents.get("pstack:poteto-agent");
  expect(agent.mode).toBe("subagent");
  expect(agent.description).toContain("Delegate subagent");
  expect(agent.system).toContain("# Poteto subagent");
  expect(agent.system).not.toMatch(/^---/);
  expect(agent.permissions.at(-1)).toEqual({ action: "question", resource: "*", effect: "deny" });
});

test("keeps an agent another plugin registered under a bundled agent's ID", async () => {
  const mine = { id: "pstack:poteto-agent", mode: "primary", system: "mine" };
  const { agents } = await setup(new Map(), new Map([[mine.id, mine]]));
  expect(agents.get("pstack:poteto-agent")).toEqual({ id: "pstack:poteto-agent", mode: "primary", system: "mine" });
  expect(agents.get("pstack:comment-sicko").mode).toBe("subagent");
});

test("Git package exposes its OpenCode server", async () => {
  expect((await import("pstack/server")).default).toBe(plugin);
});

test("registers every skill directory's whole SKILL.md body, and each noted skill's generated pointer leads to its OpenCode row", async () => {
  const { skills } = await setup();
  const skillsDir = fileURLToPath(new URL("../plugins/pstack/skills/", import.meta.url));
  const skillDirs = readdirSync(skillsDir).filter((name) => existsSync(join(skillsDir, name, "SKILL.md")));
  expect([...skills.keys()].sort()).toEqual(skillDirs.map((name) => `pstack-${name}`).sort());
  const pointed = [...skills.values()].filter((skill) => skill.content.includes(runtime.preamble)).map((skill) => skill.id);
  expect(pointed.sort()).toEqual(noteSkills(runtime, mapping).map((name) => `pstack-${name}`).sort());
  const close = "\n---\n";
  for (const skill of skills.values()) {
    expect(skill.path).toBe(join(skillsDir, skill.id.slice("pstack-".length), "SKILL.md"));
    const text = readFileSync(skill.path, "utf8");
    expect(skill.content).toBe(text.slice(text.indexOf(close) + close.length));
  }
  const link = runtime.preamble.match(/\]\(([^)]+)\)/)[1];
  for (const name of noteSkills(runtime, mapping)) {
    const skill = skills.get(`pstack-${name}`);
    expect(noteSkills(runtime, readFileSync(join(dirname(skill.path), link), "utf8"))).toContain(name);
  }
});

test("routes root sessions when the router belongs to the plugin", async () => {
  const oldConfig = process.env.XDG_CONFIG_HOME;
  const dir = scratch("pstack-opencode-");
  process.env.XDG_CONFIG_HOME = dir;
  try {
    const { skills, context } = await setup();
    const skill = skills.get("pstack-poteto-mode");
    expect(skill.content).toContain("# Poteto mode");
    expect(readFileSync(skill.path, "utf8")).toContain(skill.content);
    expect(skills.size).toBeGreaterThan(60);
    const root = { sessionID: "root", system: [] };
    await context(root);
    expect(root.system[0].text).toBe(readFileSync(new URL("../plugins/pstack/hooks/session-start-opencode.md", import.meta.url), "utf8"));
    expect(root.system[0].text).not.toMatch(/pstack:/);
    const child = { sessionID: "child", system: [] };
    await context(child);
    expect(child.system).toEqual([]);
    const arena = skills.get("pstack-arena");
    expect(skills.delete("pstack-arena")).toBe(true);
    const denied = { sessionID: "root", system: [] };
    await context(denied);
    expect(denied.system).toEqual(root.system);
    skills.set(arena.id, arena);

    const how = skills.get("pstack-how");
    skills.set("pstack-how", { id: "pstack-how", path: "/user/skill/SKILL.md", content: "user skill" });
    const shadowed = { sessionID: "root", system: [] };
    await context(shadowed);
    expect(shadowed.system).toEqual(root.system);
    skills.set(how.id, how);
    mkdirSync(join(dir, "opencode"));
    writeFileSync(join(dir, "opencode", "pstack-models.md"), "session hook: off\r\n");
    const disabled = { sessionID: "root", system: [] };
    await context(disabled);
    expect(disabled.system).toEqual([]);
    for (const id of ["pstack-reflect", "pstack-recall"]) expect(skills.get(id).content).toContain(runtime.preamble);
    expect(skill.content).not.toContain("before following this skill");
  } finally {
    if (oldConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldConfig;
  }
});

test("does not route when the router is missing", async () => {
  const { skills, context } = await setup();
  expect(skills.delete("pstack-poteto-mode")).toBe(true);
  const root = { sessionID: "root", system: [] };
  await context(root);
  expect(root.system).toEqual([]);
});

test("preserves a preexisting router from another installation and suppresses routing", async () => {
  const { skills, context } = await setup(new Map([["pstack-poteto-mode", { id: "pstack-poteto-mode", path: "/user/SKILL.md", content: "user skill" }]]));
  const root = { sessionID: "root", system: [] };
  await context(root);
  expect(skills.get("pstack-poteto-mode").content).toBe("user skill");
  expect(root.system).toEqual([]);
});

for (const { name, sheet, off } of sheetCasesFor("OpenCode 2", "plugins/pstack/opencode/index.js", "tests/opencode.test.mjs")) {
  test(`matches the shared hook switch for ${name}`, async () => {
    const dir = scratch("pstack-opencode-sheet-");
    const oldConfig = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = dir;
    try {
      const settings = join(dir, "opencode");
      mkdirSync(settings);
      writeSheet(join(settings, "pstack-models.md"), sheet);
      const { context } = await setup();
      const event = { sessionID: "root", system: [] };
      await context(event);
      expect(event.system.length).toBe(off ? 0 : 1);
    } finally {
      if (oldConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = oldConfig;
    }
  });
}

const root = fileURLToPath(new URL("..", import.meta.url));
const runtime = RUNTIMES.find((row) => row.name === "OpenCode 2");
const mapping = readFileSync(join(root, runtime.tools), "utf8");
const models = loadModels();

describe("OpenCode package", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const pathExists = (path) => existsSync(join(root, path));
  test("declares the OpenCode server entry as an ES module", () => {
    const pluginManifest = JSON.parse(readFileSync(join(root, "plugins/pstack/package.json"), "utf8"));
    expect(pluginManifest.type).toBe("module");
  });
  test("validates the native server entry and rejects a missing entry or file", () => {
    expect(() => validateOpenCodePackage(manifest, { pathExists })).not.toThrow();
    expect(() => validateOpenCodePackage({ ...manifest, exports: {} }, { pathExists })).toThrow("./server");
    expect(() => validateOpenCodePackage(manifest, { pathExists: () => false })).toThrow("does not exist");
  });
});

describe("OpenCode model names", () => {
  const section = openCodeModelNamesSection(models);
  test("uses user-requested configured IDs and names all role skills", () => {
    expect(section).toContain("providerID/modelID#variant");
    expect(section).toContain("only when the user explicitly");
    expect(section).toContain("`tools.opencode.models`");
    expect(section).toContain("`opencode_models`");
    expect(section).not.toMatch(/`(?:opus|fable|sonnet|haiku)`/);
    for (const skill of roleSkills(models)) expect(section).toContain(`\`${skill}\``);
  });
  test("matches the generated mapping section", () => expect(mapping).toContain(section));
});

describe("opencode-tools.md", () => {
  test("reflect exports only the active OpenCode session and uses native skill directories", () => {
    const row = mapping.split("\n").find((line) => line.startsWith("| `reflect` |")) ?? "";
    const missing = [
      "in place of the skill's Claude Code transcript and skill destination instructions",
      "`OPENCODE_SESSION_ID`",
      "Never select by title or recency",
      "`opencode session export <id> > <file>`",
      "`--sanitize`",
      "say the transcript was not found",
      "`.opencode/skills/<skill>/`",
      "`${XDG_CONFIG_HOME:-~/.config}/opencode/skills/<skill>/`",
      "`pstack-<skill>`",
    ].filter((phrase) => !row.includes(phrase));
    expect(missing).toEqual([]);
  });

  test("recall's row sends its transcript search to the OpenCode history section", () => {
    const row = mapping.split("\n").find((line) => line.startsWith("| `recall` |")) ?? "";
    expect(row).toContain("[OpenCode history](#opencode-history) instead of the skill's Claude Code transcript instructions");
    expect(mapping).toContain("\n## OpenCode history\n");
  });

  test("delegation distinguishes fresh children, verified worktree resumes, and idle notifications", () => {
    expect(mapping).not.toContain("`background: true`");
    expect(mapping).toContain("Omit `sessionID` for a fresh child");
    expect(mapping).toContain("`tools.opencode.session.move`");
    expect(mapping).toContain("`opencode_session_move`");
    expect(mapping).toContain("actual working directory and Git HEAD");
    expect(mapping).toContain("not proof that the assignment is complete");
    expect(mapping).toContain("inherited rules can override the agent's rules");
  });
});
