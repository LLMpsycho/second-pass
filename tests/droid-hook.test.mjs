// How session-start.sh tells a Droid session from a Claude Code one, and a Droid
// session from its subagents. tests/session-hook.test.mjs runs the sheet cases.
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { agentSkills } from "../tools/plugin-layout.mjs";
import { expectedText, pluginRoot, runHook, textOf } from "./session-hook-commands.mjs";
import { scratch } from "./scratch.mjs";

const injected = (runtime, options) => textOf(runtime, runHook(runtime, options));
const mandate = expectedText("Droid");

describe("the Droid mandate", () => {
  test("names only skills that exist, without the plugin prefix Droid does not list", () => {
    const skills = new Set(agentSkills(join(pluginRoot, "skills")).map(({ name }) => name));
    const named = [...mandate.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]);
    expect(named).toContain("poteto-mode");
    expect(named.filter((name) => !skills.has(name))).toEqual([]);
    expect(mandate).not.toContain("pstack:");
  });

  test("points at the Droid mapping", () => {
    expect(mandate).toContain("references/droid-tools.md");
  });
});

describe("Droid's SessionStart hook", () => {
  // Droid runs SessionStart in each Task subagent's session too, and names the
  // session that launched it. A subagent must not run a playbook of its own.
  test.each([
    ["a new session", { hook_event_name: "SessionStart", source: "startup" }, true],
    ["a session that continues another", { hook_event_name: "SessionStart", source: "clear", previous_session_id: "p1" }, true],
    ["a session with an empty caller", { hook_event_name: "SessionStart", source: "startup", calling_session_id: "" }, true],
    ["a session with a null caller", { hook_event_name: "SessionStart", source: "startup", calling_session_id: null }, true],
    ["a working directory that quotes the field", { hook_event_name: "SessionStart", source: "startup", cwd: '/tmp/"calling_session_id":"x"' }, true],
    ["a Task subagent", { hook_event_name: "SessionStart", source: "startup", calling_session_id: "parent-1" }, false],
  ])("%s", (_, event, injects) => {
    for (const input of [JSON.stringify(event), JSON.stringify(event, null, 2)]) {
      expect(injected("Droid", { input })).toBe(injects ? mandate : "");
    }
  });

  test("reads its own sheet, not Claude Code's", () => {
    const home = scratch("pstack-hook-");
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "pstack-models.md"), "session hook: off\n");
    expect(injected("Droid", { home })).toBe(mandate);
    expect(injected("Claude Code", { home })).toBe("");
  });
});

describe("Claude Code's SessionStart hook stays Claude Code's", () => {
  // Droid gives its hooks two equal plugin roots. A different or empty one was
  // inherited from the shell that started Claude Code.
  test.each([["another plugin's", tmpdir()], ["an empty", ""]])("with %s DROID_PLUGIN_ROOT inherited", (_, root) => {
    const env = { DROID_PLUGIN_ROOT: root };
    expect(injected("Claude Code", { env })).toBe(expectedText("Claude Code"));
    expect(injected("Claude Code", { env, sheet: "session hook: off\n" })).toBe("");
  });

  test("with a caller in the hook input", () => {
    expect(injected("Claude Code", { input: JSON.stringify({ calling_session_id: "parent-1" }) })).toBe(expectedText("Claude Code"));
  });
});
