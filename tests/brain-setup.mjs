// Setup shared by the Brainmaxxing test files that run in bun. It is the one place that says how
// a test gets an enabled checkout and how it reads the result of a CLI command.
import { expect, onTestFinished } from "bun:test";
import { enabledCheckout, saveArgs } from "./brain-harness.mjs";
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
