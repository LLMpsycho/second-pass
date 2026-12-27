// Droid build contracts: the plugin directory stays one Droid translates from
// the Claude Code layout, and the model section says how a role gets its model.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { droidModelNamesSection, validateDroidPackage } from "../tools/harnesses/droid.mjs";
import { roleSkills } from "../tools/harnesses/shared.mjs";
import { loadModels } from "../tools/models.mjs";
import { PLUGIN } from "../tools/plugin.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const droid = RUNTIMES.find((runtime) => runtime.name === "Droid");
const mapping = readFileSync(join(repoRoot, droid.tools), "utf8");
const models = loadModels();

describe("Droid packaging", () => {
  const inTree = (rel) => existsSync(join(repoRoot, rel));

  test("the shipped plugin is one Droid translates", () => {
    expect(droid.manifest).toBe(`${PLUGIN}/.claude-plugin/plugin.json`);
    expect(() => validateDroidPackage({ pathExists: inTree })).not.toThrow();
  });

  test.each([".factory-plugin", "droids"])("a native %s in the plugin fails, since Droid would stop translating agents/", (dir) => {
    const pathExists = (rel) => rel === `${PLUGIN}/${dir}` || inTree(rel);
    expect(() => validateDroidPackage({ pathExists })).toThrow(`${PLUGIN}/${dir}: Droid reads this instead`);
  });
});

describe("droid-tools.md", () => {
  const section = droidModelNamesSection(models);

  test("no skill opens with a line that points here, since the mandate already does", () => {
    expect(droid.preamble).toBeNull();
  });

  test("the Model names section names no Claude alias and is the one the file carries", () => {
    expect(section).not.toMatch(/`(?:opus|fable|sonnet|haiku)`/);
    expect(mapping).toContain(section);
  });

  test("it names the sheet, the run that takes a model, and every skill that dispatches on a role model", () => {
    expect(section).toContain("`~/.factory/pstack-models.md`");
    expect(section).toContain("PSTACK_SESSION_HOOK=off droid exec -m '<model>' -r <level>");
    for (const skill of roleSkills(models)) expect(section).toContain(`\`${skill}\``);
  });

  test("a prefixed name appears only where the file says to drop the prefix", () => {
    const lines = mapping.split("\n").filter((line) => line.includes("pstack:"));
    expect(lines).toEqual([expect.stringMatching(/^Droid lists skills and droids without a plugin prefix\./), expect.stringMatching(/^poteto-mode's Subagents section sets Claude-specific defaults/)]);
  });
});
