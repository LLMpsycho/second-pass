// The approval rule of every instruction that can lead to a Brain save. Only text carries this
// rule: no code can tell an approved text from a draft. A scripted model cannot prove that a real
// model obeys the rule, so these tests pin what the model receives. A workflow that loses its rule
// fails here.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { brainTools } from "../plugins/pstack/opencode/brain-tools.js";

const skill = (name) => readFileSync(fileURLToPath(new URL(`../plugins/pstack/skills/${name}/SKILL.md`, import.meta.url)), "utf8");

test.each([
  ["brain", ["Save only when the user asked you to save that exact content, or approved the exact proposal.", "Save the approved text unchanged."]],
  ["brain-plan", ["Invoking this skill alone does not save the plan.", "only after the user approves that exact plan, or asks you to save it"]],
  ["reflect", ["Wait for approval before you edit a skill or save a record."]],
  ["ruminate", ["Wait for approval. Save only approved, sanitized records"]],
  ["meditate", ["Wait for approval before you save a record or edit a skill."]],
  ["brain-review", ["do not save or correct a record"]],
  ["poteto-mode", ["Never save at startup, or turn Brain on or off unasked."]],
])("the %s skill states when a record may be saved", (name, rules) => {
  const text = skill(name);
  for (const rule of rules) expect(text).toContain(rule);
});

test("the save tool tells the model to call it only for an approved text", () => {
  const save = brainTools({}).find((tool) => tool.name === "pstack_brain_save");
  expect(save.description).toContain("only when the user asked to save this exact text or approved this exact proposal");
});
