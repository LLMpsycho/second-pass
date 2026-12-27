import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "./scratch.mjs";

const proveScript = fileURLToPath(new URL("../plugins/pstack/skills/show-me-your-work/scripts/prove.sh", import.meta.url));

const prove = (cwd, ...args) => spawnSync("bash", [proveScript, ...args], { cwd, encoding: "utf8" });
const check = (cwd, ...command) => prove(cwd, "decisions.tsv", "auth", "reset works", "users asked", "--", ...command);

function rows(dir) {
  const [, ...lines] = readFileSync(join(dir, "decisions.tsv"), "utf8").trimEnd().split("\n");
  return lines.map((line) => {
    const [, phase, decision, why, evidence, result] = line.split("\t");
    return { phase, decision, why, evidence, result };
  });
}

const savedOutput = (dir, row) => readFileSync(join(dir, row.evidence.split(",")[0]), "utf8");

function gitRepo(dir) {
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "file.txt"), "base\n");
  git("add", "file.txt");
  git("commit", "-q", "-m", "base");
  return git;
}

test("a passing check gets a row with its command, its whole output and its last line", () => {
  const dir = scratch("pstack-prove-");
  const script = "for i in 1 2 3 4 5 6 7 8; do echo line $i; done; echo warning >&2; echo; echo '14 pass'; echo";
  const { status, stdout } = check(dir, "bash", "-c", script);
  const [row] = rows(dir);
  expect(status).toBe(0);
  expect(row).toMatchObject({ phase: "auth", decision: "reset works", why: "users asked", result: "exit 0: 14 pass" });
  expect(row.evidence).toContain("ran: bash -c ");
  expect(savedOutput(dir, row)).toBe(`${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `line ${i}\n`).join("")}warning\n\n14 pass\n\n`);
  expect(stdout).toContain("14 pass");
  expect(stdout).not.toContain("line 1\n");
});

test("a failing check is logged as a failure and keeps the command's status", () => {
  const dir = scratch("pstack-prove-");
  expect(check(dir, "bash", "-c", "echo '1 fail'; exit 3").status).toBe(3);
  expect(check(dir, "bash", "-c", "echo '1 pass'").status).toBe(0);
  const logged = rows(dir);
  expect(logged.map((row) => row.result)).toEqual(["exit 3: 1 fail", "exit 0: 1 pass"]);
  expect(logged.map((row) => savedOutput(dir, row))).toEqual(["1 fail\n", "1 pass\n"]);
});

// Some runners print their counts and then a duration, or the failing tests.
test.each([
  ["Node.js", "ℹ tests 7\nℹ suites 0\nℹ pass 6\nℹ fail 1\nℹ cancelled 0\nℹ duration_ms 49.6\n\n✖ failing tests:\n\n  }\n", "pass 6, fail 1"],
  ["Node.js TAP", "# tests 7\n# pass 7\n# fail 0\n# duration_ms 49.6\n", "pass 7, fail 0"],
  ["Bun", "\n 14 pass\n 0 fail\n 22 expect() calls\nRan 14 tests across 1 file. [699.00ms]\n", "14 pass, 0 fail"],
  ["Jest", "Test Suites: 1 failed, 1 total\nTests:       1 failed, 14 passed, 15 total\nTime:        0.4 s\n", "Tests: 1 failed, 14 passed, 15 total"],
  ["Vitest", " Test Files  1 passed (1)\n      Tests  5 passed (5)\n   Duration  120ms\n", "Tests 5 passed (5)"],
  ["Mocha", "  4 passing (8ms)\n  1 failing\n\n  1) cart\n       adds up:\n", "4 passing (8ms), 1 failing"],
  ["pytest", "FAILED test_a.py::test_x\n==== 1 failed, 2 passed in 0.12s ====\n", "1 failed, 2 passed in 0.12s"],
  ["RSpec", "5 examples, 1 failure\n\nFailed examples:\n\nrspec ./cart_spec.rb:3 # Cart\n", "5 examples, 1 failure"],
  ["Cargo", "test result: FAILED. 1 passed; 1 failed\n\nerror: test failed, to rerun pass `--lib`\n", "test result: FAILED. 1 passed; 1 failed"],
  ["a runner that prints in color", "\u001b[34mℹ pass 6\u001b[39m\n\u001b[31mℹ fail 1\u001b[39m\n\u001b[34mℹ duration_ms 49.6\u001b[39m\n", "pass 6, fail 1"],
  ["a colored last line", "checked 3 files\n\u001b[1;32m0 problems\u001b[0m\n", "0 problems"],
  ["a tool that counts no tests", "checked 3 files\n0 problems\n", "0 problems"],
])("the result shows the counts that %s prints", (_, printed, shown) => {
  const dir = scratch("pstack-prove-");
  writeFileSync(join(dir, "out.txt"), printed);
  check(dir, "cat", "out.txt");
  expect(rows(dir)[0].result).toBe(`exit 0: ${shown}`);
});

test("a reader that closes the pipe early does not cost the row", () => {
  const dir = scratch("pstack-prove-");
  const piped = 'bash "$0" decisions.tsv auth decision why -- bash -c "sleep 0.2; echo bad; exit 7" | true; exit "${PIPESTATUS[0]}"';
  expect(spawnSync("bash", ["-c", piped, proveScript], { cwd: dir }).status).toBe(7);
  expect(rows(dir).map((row) => row.result)).toEqual(["exit 7: bad"]);
});

test("a check that cannot start is logged as a failure", () => {
  const dir = scratch("pstack-prove-");
  expect(check(dir, "pstack-no-such-program").status).toBe(127);
  expect(rows(dir)[0].result).toStartWith("exit 127: ");
});

test("a silent check says it printed nothing", () => {
  const dir = scratch("pstack-prove-");
  expect(check(dir, "true").status).toBe(0);
  expect(rows(dir)[0].result).toBe("exit 0, no output");
});

test("a shell builtin cannot end the script before its row is written", () => {
  const dir = scratch("pstack-prove-");
  expect(check(dir, "exit", "0").status).toBe(0);
  expect(rows(dir).length).toBe(1);
});

test.each([
  ["no command", ["decisions.tsv", "auth", "reset works", "users asked", "--"]],
  ["no separator", ["decisions.tsv", "auth", "reset works", "users asked", "touch", "ran"]],
  ["a missing reason", ["decisions.tsv", "auth", "reset works", "--", "touch", "ran"]],
])("a call with %s runs nothing and writes nothing", (_, args) => {
  const dir = scratch("pstack-prove-");
  const { status, stderr } = prove(dir, ...args);
  expect(status).toBe(2);
  expect(stderr).toStartWith("usage: prove.sh ");
  expect(readdirSync(dir)).toEqual([]);
});

test("a passing check whose row cannot be written does not report success", () => {
  const dir = scratch("pstack-prove-");
  mkdirSync(join(dir, "decisions.tsv"));
  expect(check(dir, "true").status).not.toBe(0);
});

test("the evidence names the commit, and says when the code tested is not that commit", () => {
  const dir = scratch("pstack-prove-");
  const git = gitRepo(dir);
  const commit = git("rev-parse", "--short", "HEAD");
  check(dir, "true");
  writeFileSync(join(dir, "new.txt"), "not committed\n");
  check(dir, "true");
  const [clean, dirty] = rows(dir).map((row) => row.evidence);
  expect(clean).toContain(`, commit ${commit}, ran: true`);
  expect(dirty).toContain(`, commit ${commit} with uncommitted changes, ran: true`);
});

test("the log and the saved output stay out of git status without a .gitignore in the work dir", () => {
  const dir = scratch("pstack-prove-");
  const git = gitRepo(dir);
  prove(dir, ".audit/task.tsv", "auth", "reset works", "users asked", "--", "true");
  expect(readdirSync(join(dir, ".audit")).sort()).toEqual(["task-proof", "task.tsv"]);
  expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  expect(existsSync(join(dir, ".gitignore"))).toBe(false);
});
