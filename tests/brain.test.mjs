import { expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "./scratch.mjs";

const cli = fileURLToPath(new URL("../plugins/pstack/skills/brain/scripts/vault.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../plugins/pstack/skills/brain/scripts/after-claude-edit.mjs", import.meta.url));

function vault() {
  const root = scratch("pstack-brain-");
  expect(spawnSync("git", ["init", "-q", root]).status).toBe(0);
  const brain = join(root, "brain");
  const index = join(brain, "index.md");
  const run = (command, cwd = root) => spawnSync("node", [cli, command], { cwd, encoding: "utf8" });
  return { root, brain, index, run };
}

test("requires opt-in and repairs flat and nested index entries without touching handwritten text", () => {
  const { brain, index, run } = vault();
  expect(run("list").status).toBe(1);
  expect(existsSync(brain)).toBe(false);
  mkdirSync(brain);
  writeFileSync(index, "# My existing vault\n\nCustom entry.\n");
  expect(run("init").status).toBe(0);
  writeFileSync(join(brain, "Local note.md"), "# Local\n");
  mkdirSync(join(brain, "plans"));
  writeFileSync(join(brain, "plans", "index.md"), "# Plans\n");
  expect(run("check").status).toBe(1);
  expect(run("sync").status).toBe(0);
  const contents = readFileSync(index, "utf8");
  expect(contents).toStartWith("# My existing vault\n\nCustom entry.\n");
  expect(contents).toContain("(Local%20note.md)");
  expect(contents).toContain("(plans/index.md)");
  expect(run("check").status).toBe(0);
  expect(run("list", join(brain, "plans")).stdout).toContain("plans/index.md");
  expect(run("init").status).toBe(0);
  expect(readFileSync(index, "utf8")).toBe(contents);
});

test.skipIf(process.platform === "win32")("rejects a symlinked vault or index without touching the target", () => {
  const outside = scratch("pstack-brain-outside-");
  const target = join(outside, "index.md");
  writeFileSync(target, "outside\n");
  const first = vault();
  symlinkSync(outside, first.brain);
  expect(first.run("init").status).toBe(1);
  const second = vault();
  mkdirSync(second.brain);
  symlinkSync(target, second.index);
  expect(second.run("init").status).toBe(1);
  expect(readFileSync(target, "utf8")).toBe("outside\n");

  const third = vault();
  expect(third.run("init").status).toBe(0);
  symlinkSync(outside, join(third.brain, "outside"));
  symlinkSync(target, join(third.brain, "elsewhere.md"));
  expect(third.run("list").stdout).not.toMatch(/outside|elsewhere/);
});

test("Claude edit hook refreshes only the opt-in vault of the active worktree", () => {
  const current = vault();
  const other = vault();
  const edited = (path) => spawnSync("node", [hook], {
    input: JSON.stringify({ cwd: current.root, tool_input: { file_path: path } }),
    encoding: "utf8",
  });

  expect(edited(join(current.brain, "new.md")).status).toBe(0);
  expect(existsSync(current.brain)).toBe(false);
  expect(current.run("init").status).toBe(0);
  expect(other.run("init").status).toBe(0);
  writeFileSync(join(current.brain, "decision.md"), "# Decision\n");
  writeFileSync(join(other.brain, "unrelated.md"), "# Unrelated\n");
  expect(edited(join(other.brain, "unrelated.md")).status).toBe(0);
  expect(current.run("check").status).toBe(1);
  expect(edited("brain/decision.md").status).toBe(0);
  expect(current.run("check").status).toBe(0);
  expect(readFileSync(current.index, "utf8")).toContain("(decision.md)");
  expect(readFileSync(current.index, "utf8")).not.toContain("unrelated");
  expect(other.run("check").status).toBe(1);
});

test("inline and fenced marker examples cannot enable the vault or be overwritten", () => {
  const { root, brain, index, run } = vault();
  mkdirSync(brain);
  const text = [
    "# Examples",
    "Use `<!-- pstack:brain:start -->` and `<!-- pstack:brain:end -->`.",
    "```markdown",
    "<!-- pstack:brain:start -->",
    "Preserve this example.",
    "<!-- pstack:brain:end -->",
    "```",
    "",
  ].join("\n");
  writeFileSync(index, text);
  writeFileSync(join(brain, "note.md"), "# Note\n");
  const edit = spawnSync("node", [hook], {
    input: JSON.stringify({ cwd: root, tool_input: { file_path: "brain/note.md" } }),
  });
  expect(edit.status).toBe(0);
  expect(readFileSync(index, "utf8")).toBe(text);
  expect(run("list").status).toBe(1);
  expect(run("init").status).toBe(0);
  expect(readFileSync(index, "utf8")).toStartWith(text);
  expect(run("check").status).toBe(0);
});

test("ignores inherited Git location overrides when enabling a vault", () => {
  const current = vault();
  const other = vault();
  const result = spawnSync("node", [cli, "init"], {
    cwd: current.root,
    env: { ...process.env, GIT_DIR: join(other.root, ".git"), GIT_WORK_TREE: other.root },
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  expect(existsSync(current.index)).toBe(true);
  expect(existsSync(other.brain)).toBe(false);
});

test("concurrent refreshes finish with both notes after an abandoned staging directory", async () => {
  const { root, brain, index, run } = vault();
  expect(run("init").status).toBe(0);
  mkdirSync(join(brain, ".pstack-index-interrupted"));
  writeFileSync(join(brain, "one.md"), "# One\n");
  writeFileSync(join(brain, "two.md"), "# Two\n");
  const refresh = () => new Promise((resolve, reject) => {
    const child = spawn("node", [cli, "sync"], { cwd: root, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(await Promise.all([refresh(), refresh()])).toEqual([0, 0]);
  const contents = readFileSync(index, "utf8");
  expect(contents).toContain("(one.md)");
  expect(contents).toContain("(two.md)");
  expect(run("check").status).toBe(0);
});
