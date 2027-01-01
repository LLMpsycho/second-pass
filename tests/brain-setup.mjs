// Setup shared by the Brainmaxxing test files that run in bun. It is the one place that says how
// a test gets an enabled checkout and how it reads the result of a CLI command.
import { expect, onTestFinished } from "bun:test";
import { startFixture } from "./brain-fixture.mjs";
import { createWorkspace, enabledCheckout, saveArgs } from "./brain-harness.mjs";
import { scratch } from "./scratch.mjs";

// A fixture server, an operator home and one enabled checkout. All three go when the test ends.
export const setup = (options) => enabledCheckout({ makeDir: scratch, onFinish: onTestFinished, ...options });

// The exit status of a CLI command, and the `status` field of its JSON result.
export const outcome = (result) => [result.status, result.json?.status];

// Saves through the CLI, and returns the JSON result of a save that stored its revision.
export async function stored(brain, fields, text) {
  const result = await brain(saveArgs(fields), { input: text });
  expect(outcome(result), result.stdout + result.stderr).toEqual([0, "stored"]);
  return result.json;
}

// A fixture server and an operator home without a Brain setting. The test adds the checkouts.
export async function emptyWorkspace() {
  const fixture = await startFixture();
  onTestFinished(() => fixture.close());
  return { fixture, workspace: createWorkspace({ makeDir: scratch, apiUrl: fixture.url }) };
}

export async function enable(brain, ...args) {
  const result = await brain(["enable", ...args]);
  expect(outcome(result), result.stdout + result.stderr).toEqual([0, "ok"]);
  return result.json;
}

// Saves one note, and returns its record ID.
export const storedId = async (brain, topic, text) => (await stored(brain, { topic, title: `Title of ${topic}` }, text)).id;

const ANY_ID = `pstack.brain.v1.${"0".repeat(24)}.note.x.${"0".repeat(32)}`;

// Every store command answers `disabled`. Only `status` treats that as success.
export async function expectOff(brain, label = "") {
  const status = await brain(["status"]);
  expect(status.status, label).toBe(0);
  expect(status.json, label).toMatchObject({ status: "disabled", enabled: false });
  expect(outcome(await brain(["list"])), label).toEqual([1, "disabled"]);
  expect(outcome(await brain(["get", ANY_ID])), label).toEqual([1, "disabled"]);
  expect(outcome(await brain(saveArgs({ topic: "off", title: "Off" }), { input: "Body." })), label).toEqual([1, "disabled"]);
  return status.json.message;
}
