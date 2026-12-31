// Enablement and project scope: which checkout may read and write which records.
import { expect, onTestFinished, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startFixture } from "./brain-fixture.mjs";
import { createWorkspace, git, ORIGIN, saveArgs, TAGS } from "./brain-harness.mjs";
import { scratch } from "./scratch.mjs";

async function setup() {
  const fixture = await startFixture();
  onTestFinished(() => fixture.close());
  return { fixture, workspace: createWorkspace({ makeDir: scratch, apiUrl: fixture.url }) };
}

const outcome = (result) => [result.status, result.json?.status];

async function enable(brain, ...args) {
  const result = await brain(["enable", ...args]);
  expect(outcome(result), result.stdout + result.stderr).toEqual([0, "ok"]);
  return result.json;
}

async function stored(brain, topic, text) {
  const result = await brain(saveArgs({ topic, title: `Title of ${topic}` }), { input: text });
  expect(outcome(result), result.stdout + result.stderr).toEqual([0, "stored"]);
  return result.json.id;
}

// Every command of the CLI, run in a directory that must get no scope.
async function expectDenied(workspace, directory, name) {
  const forged = workspace.brainIn(directory);
  for (const command of [["status"], ["list"], ["enable"], ["disable"]]) {
    expect(outcome(await forged(command)), `${name}: ${command}`).toEqual([1, "denied"]);
  }
  expect(outcome(await forged(saveArgs({ topic: "forged", title: "Forged" }), { input: "Body." })), name).toEqual([1, "denied"]);
}

test("before enable, status reports disabled without a request, and list and save refuse", async () => {
  const { fixture, workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  const status = await brain(["status"]);
  expect(status.status).toBe(0);
  expect(status.json).toMatchObject({ status: "disabled", enabled: false });
  expect(outcome(await brain(["list"]))).toEqual([1, "disabled"]);
  expect(outcome(await brain(saveArgs({ topic: "early", title: "Early" }), { input: "Body." }))).toEqual([1, "disabled"]);
  expect(outcome(await brain(["get", `pstack.brain.v1.${"0".repeat(24)}.note.x.${"0".repeat(32)}`]))).toEqual([1, "disabled"]);
  expect(fixture.requests).toEqual([]);

  const enabled = await enable(brain);
  expect(enabled).toMatchObject({ enabled: true, repo: "github.com/acme/widgets", project: "widgets", tags: TAGS });
  expect(fixture.requests).toEqual([]);
  expect((await brain(["status"])).json).toMatchObject({
    status: "ok", enabled: true, repo: "github.com/acme/widgets", project: "widgets", tags: TAGS,
    bank: workspace.bankId, writable: true, server: "reachable", records: 0, complete: true,
  });

  const settings = workspace.settingsFile(root);
  expect(statSync(settings).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(settings)).mode & 0o777).toBe(0o700);
  expect(readFileSync(settings, "utf8")).toBe(
    `${JSON.stringify({ schemaVersion: 1, root, repo: "github.com/acme/widgets", binding: "origin" }, null, 2)}\n`,
  );

  expect((await brain(["disable"])).json).toMatchObject({ status: "ok", enabled: false, removed: true });
  expect(existsSync(settings)).toBe(false);
  expect(outcome(await brain(["list"]))).toEqual([1, "disabled"]);
  expect((await brain(["disable"])).json).toMatchObject({ status: "ok", enabled: false, removed: false });
}, 30_000);

test("every GitHub form of one origin gives the same repository key and tags", async () => {
  const { workspace } = await setup();
  const forms = [
    "git@github.com:Acme/Widgets.git",
    "https://github.com/acme/widgets",
    "https://url-user:url-secret-value@github.com/Acme/Widgets.git/",
    "ssh://git@github.com/Acme/Widgets.git",
    "ssh://git@ssh.github.com:443/acme/widgets",
    "git://github.com/ACME/WIDGETS.git",
  ];
  for (const origin of forms) {
    const { root, brain } = workspace.checkout({ origin });
    const result = await brain(["enable"]);
    expect(result.json, origin).toMatchObject({ status: "ok", repo: "github.com/acme/widgets", tags: TAGS });
    expect(result.stdout + result.stderr).not.toContain("url-secret-value");
    expect(readFileSync(workspace.settingsFile(root), "utf8"), origin).not.toContain("url-secret-value");
  }

  for (const origin of ["https://gitlab.com/acme/widgets.git", "https://github.com.evil.example/acme/widgets", "https://github.com/acme", "/srv/git/widgets.git"]) {
    const { brain } = workspace.checkout({ origin });
    expect(outcome(await brain(["enable"])), origin).toEqual([1, "invalid"]);
  }
}, 60_000);

test("a renamed clone is disabled until it is enabled again, and then reads the same record", async () => {
  const { workspace } = await setup();
  const parent = scratch("pstack-brain-clones-");
  const first = workspace.checkout({ origin: ORIGIN, directory: join(parent, "widgets") });
  await enable(first.brain);
  const id = await stored(first.brain, "rename", "Written before the rename.");

  const moved = join(parent, "widgets-renamed");
  renameSync(first.root, moved);
  const brain = workspace.brainIn(moved);
  expect(outcome(await brain(["list"]))).toEqual([1, "disabled"]);
  expect(outcome(await brain(["get", id, "--text"]))).toEqual([1, "disabled"]);
  await enable(brain);
  expect((await brain(["get", id, "--text"])).stdout).toBe("Written before the rename.");
}, 30_000);

test("a linked worktree inherits the binding of the main checkout", async () => {
  const { workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  git(root, workspace.env, "commit", "-q", "--allow-empty", "-m", "initial");
  const linked = join(scratch("pstack-brain-linked-"), "feature");
  git(root, workspace.env, "worktree", "add", "-q", "-b", "feature", linked);
  const inLinked = workspace.brainIn(linked);

  expect((await inLinked(["status"])).json).toMatchObject({ status: "disabled", enabled: false });
  await enable(brain);
  expect((await inLinked(["status"])).json).toMatchObject({ status: "ok", enabled: true, repo: "github.com/acme/widgets" });
  const id = await stored(inLinked, "worktree", "Written in the linked worktree.");
  expect((await brain(["get", id, "--text"])).stdout).toBe("Written in the linked worktree.");

  // The linked worktree is workspace content too: it supplies neither settings nor a connection.
  expect(outcome(await inLinked(["list"], { env: { XDG_CONFIG_HOME: join(linked, ".config") } }))).toEqual([1, "denied"]);
  copyFileSync(workspace.env.HINDSIGHT_CONFIG, join(linked, "hindsight.json"));
  expect(outcome(await inLinked(["list"], { env: { HINDSIGHT_CONFIG: join(linked, "hindsight.json") } }))).toEqual([1, "denied"]);
}, 30_000);

test("a directory that forges a link to an enabled checkout gets none of its scope", async () => {
  const { fixture, workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  git(root, workspace.env, "commit", "-q", "--allow-empty", "-m", "initial");
  const linked = join(scratch("pstack-brain-linked-"), "feature");
  git(root, workspace.env, "worktree", "add", "-q", "-b", "feature", linked);
  await enable(brain);

  const gitDir = join(root, ".git");
  const forgeries = [
    ["a .git file that names the .git of the checkout", (directory) => writeFileSync(join(directory, ".git"), `gitdir: ${gitDir}\n`)],
    ["a .git file that names the entry of a linked worktree", (directory) => {
      writeFileSync(join(directory, ".git"), `gitdir: ${join(gitDir, "worktrees", "feature")}\n`);
    }],
    ["a .git directory that names the .git of the checkout as its common directory", (directory) => {
      mkdirSync(join(directory, ".git"));
      writeFileSync(join(directory, ".git", "commondir"), `${gitDir}\n`);
      copyFileSync(join(gitDir, "HEAD"), join(directory, ".git", "HEAD"));
    }],
  ];
  for (const [name, forge] of forgeries) {
    const directory = scratch("pstack-brain-forged-");
    forge(directory);
    await expectDenied(workspace, directory, name);
  }
  expect(fixture.requests).toEqual([]);

  // The checkout is still enabled, and its registered worktree still shares its scope.
  expect((await brain(["status"])).json).toMatchObject({ status: "ok", enabled: true });
  expect((await workspace.brainIn(linked)(["status"])).json).toMatchObject({ status: "ok", enabled: true });
}, 60_000);

test("a directory outside the checkout gets no scope when Git reports the checkout as its top level", async () => {
  const { fixture, workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  git(root, workspace.env, "commit", "-q", "--allow-empty", "-m", "initial");
  await enable(brain);
  const gitDir = join(root, ".git");
  const config = (...args) => git(root, workspace.env, "config", ...args);

  // core.worktree in the configuration of the repository: Git then reports the checkout as the
  // top level of every directory that points at the repository.
  config("core.worktree", root);
  const pointing = scratch("pstack-brain-forged-");
  writeFileSync(join(pointing, ".git"), `gitdir: ${gitDir}\n`);
  await expectDenied(workspace, pointing, "core.worktree in the repository");
  expect(fixture.requests).toEqual([]);
  // The checkout itself keeps its scope with this setting.
  expect((await brain(["status"])).json).toMatchObject({ status: "ok", enabled: true });
  config("--unset", "core.worktree");
  const before = fixture.requests.length;

  // core.worktree in a forged Git directory: a repository with per-worktree configuration reads it.
  config("extensions.worktreeConfig", "true");
  const own = scratch("pstack-brain-forged-");
  mkdirSync(join(own, ".git"));
  writeFileSync(join(own, ".git", "commondir"), `${gitDir}\n`);
  copyFileSync(join(gitDir, "HEAD"), join(own, ".git", "HEAD"));
  writeFileSync(join(own, ".git", "config.worktree"), `[core]\n\tworktree = ${root}\n`);
  await expectDenied(workspace, own, "core.worktree in a forged Git directory");

  expect(fixture.requests).toHaveLength(before);
  expect((await brain(["status"])).json).toMatchObject({ status: "ok", enabled: true });
}, 60_000);

test("a directory inside .git is unavailable, and a subdirectory of the checkout works", async () => {
  const { fixture, workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  await enable(brain);

  const inside = join(root, ".git", "inside");
  mkdirSync(inside);
  const fromInside = workspace.brainIn(inside);
  const refusals = [
    await fromInside(["status"]), await fromInside(["list"]), await fromInside(["enable"]),
    await fromInside(saveArgs({ topic: "inside", title: "Inside" }), { input: "Body." }),
  ];
  for (const refusal of refusals) {
    expect(outcome(refusal), refusal.stdout).toEqual([1, "unavailable"]);
    expect(refusal.json.message).toContain("working tree");
  }
  expect(fixture.requests).toEqual([]);

  const nested = join(root, "packages", "app");
  mkdirSync(nested, { recursive: true });
  const fromNested = workspace.brainIn(nested);
  expect((await fromNested(["status"])).json).toMatchObject({ status: "ok", enabled: true, repo: "github.com/acme/widgets" });
  const id = await stored(fromNested, "nested", "Written in a subdirectory.");
  expect((await brain(["get", id, "--text"])).stdout).toBe("Written in a subdirectory.");
}, 30_000);

test("a Git that cannot list the worktrees of the repository gives no scope", async () => {
  const { fixture, workspace } = await setup();
  const { brain } = workspace.checkout({ origin: ORIGIN });
  await enable(brain);
  // This wrapper fails the worktree command, as a Git older than 2.36 fails its -z option.
  const bin = scratch("pstack-brain-bin-");
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\nfor word in "$@"; do [ "$word" = worktree ] && exit 129; done\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:${workspace.env.PATH}` };
  for (const refusal of [await brain(["status"], { env }), await brain(["list"], { env })]) {
    expect(outcome(refusal), refusal.stdout).toEqual([1, "unavailable"]);
    expect(refusal.json.message).toContain("list the worktrees");
  }
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("changing origin after enabling is denied", async () => {
  const { fixture, workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  await enable(brain);
  const id = await stored(brain, "origin", "Written for Acme.");
  git(root, workspace.env, "remote", "set-url", "origin", "git@github.com:Mallory/Widgets.git");
  fixture.requests.length = 0;
  expect(outcome(await brain(["list"]))).toEqual([1, "denied"]);
  expect(outcome(await brain(["status"]))).toEqual([1, "denied"]);
  const read = await brain(["get", id, "--text"]);
  expect(outcome(read)).toEqual([1, "denied"]);
  expect(read.stdout).not.toContain("Written for Acme.");
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("a checkout without an origin needs --repo, and a later GitHub origin is denied", async () => {
  const { workspace } = await setup();
  const { root, brain } = workspace.checkout();
  expect(outcome(await brain(["enable"]))).toEqual([1, "invalid"]);
  expect(outcome(await brain(["enable", "--repo", "Not A Key"]))).toEqual([1, "invalid"]);
  const enabled = await enable(brain, "--repo", "local/widgets");
  expect(enabled).toMatchObject({ repo: "local/widgets", project: "widgets", tags: ["project:widgets", "repo:local/widgets", "pstack:brain"] });
  expect(JSON.parse(readFileSync(workspace.settingsFile(root), "utf8"))).toEqual({
    schemaVersion: 1, root, repo: "local/widgets", binding: "explicit", origin: "none",
  });
  const id = await stored(brain, "explicit", "Written under an explicit key.");
  expect((await brain(["get", id, "--text"])).stdout).toBe("Written under an explicit key.");

  git(root, workspace.env, "remote", "add", "origin", ORIGIN);
  expect(outcome(await brain(["list"]))).toEqual([1, "denied"]);
  expect(outcome(await brain(["enable", "--repo", "local/widgets"]))).toEqual([1, "invalid"]);
}, 30_000);

test("a fork with the same name and another owner cannot list or get the first project's record", async () => {
  const { fixture, workspace } = await setup();
  const acme = workspace.checkout({ origin: ORIGIN });
  const fork = workspace.checkout({ origin: "https://github.com/Mallory/Widgets.git" });
  await enable(acme.brain);
  expect(await enable(fork.brain)).toMatchObject({ repo: "github.com/mallory/widgets", project: "widgets" });
  const id = await stored(acme.brain, "private", "Only for Acme.");
  expect((await acme.brain(["list"])).json.topics).toHaveLength(1);

  fixture.requests.length = 0;
  const listing = await fork.brain(["list"]);
  expect(listing.json).toMatchObject({ status: "ok", complete: true, skipped: 0, topics: [] });
  expect((await fork.brain(["list", "--query", "Acme"])).json.topics).toEqual([]);
  for (const args of [["get", id, "--text"], ["get", id]]) {
    const read = await fork.brain(args);
    expect(read.status).toBe(1);
    expect(read.stdout + read.stderr).not.toContain("Only for Acme.");
  }
  expect(fixture.count("GET", /\/documents\/pstack/)).toBe(0);
}, 30_000);

test("inherited GIT_DIR and GIT_WORK_TREE are ignored", async () => {
  const { workspace } = await setup();
  const acme = workspace.checkout({ origin: ORIGIN });
  const other = workspace.checkout({ origin: "git@github.com:Mallory/Other.git" });
  await enable(acme.brain);
  const env = { GIT_DIR: join(other.root, ".git"), GIT_WORK_TREE: other.root };
  expect((await acme.brain(["status"], { env })).json).toMatchObject({ status: "ok", repo: "github.com/acme/widgets" });
  expect((await other.brain(["status"], { env: { GIT_DIR: join(acme.root, ".git"), GIT_WORK_TREE: acme.root } })).json)
    .toMatchObject({ status: "disabled", enabled: false });
}, 30_000);

test("the Git child receives none of the caller's secrets", async () => {
  const { workspace } = await setup();
  const { brain } = workspace.checkout({ origin: ORIGIN });
  // A wrapper named git, first on PATH, records the environment it was started with.
  const bin = scratch("pstack-brain-bin-");
  const seen = join(bin, "environment.txt");
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\nenv >> '${seen}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  const env = {
    PATH: `${bin}:${workspace.env.PATH}`,
    HINDSIGHT_API_TOKEN: "token-secret-value",
    GIT_DIR: join(bin, "elsewhere.git"),
    AWS_SECRET_ACCESS_KEY: "unrelated-secret-value",
  };
  expect(outcome(await brain(["enable"], { env }))).toEqual([0, "ok"]);
  expect(outcome(await brain(["status"], { env }))).toEqual([0, "ok"]);
  const plan = await brain(saveArgs({ kind: "plan", topic: "environment", title: "Environment" }), { input: "Body.", env });
  expect(outcome(plan), plan.stdout + plan.stderr).toEqual([0, "stored"]);

  const recorded = readFileSync(seen, "utf8");
  expect(recorded).toContain(`HOME=${workspace.home}\n`);
  expect(recorded).toContain(`XDG_CONFIG_HOME=${workspace.env.XDG_CONFIG_HOME}\n`);
  for (const leaked of ["HINDSIGHT_API_TOKEN", "token-secret-value", "GIT_DIR", "AWS_SECRET_ACCESS_KEY", "unrelated-secret-value", "HINDSIGHT_CONFIG"]) {
    expect(recorded, leaked).not.toContain(leaked);
  }
}, 30_000);

test("eight enable commands started together in eight checkouts enable all eight, and eight disable commands leave none", async () => {
  const { workspace } = await setup();
  const checkouts = Array.from({ length: 8 }, (_, index) => workspace.checkout({ origin: `https://github.com/acme/project-${index}.git` }));
  const together = (args) => Promise.all(checkouts.map(({ brain }) => brain(args)));
  // A writer that shared a file with another checkout lost an entry in about one burst of forty,
  // so the checkouts race several times.
  for (let round = 0; round < 6; round++) {
    for (const result of await together(["enable"])) expect(outcome(result), result.stdout + result.stderr).toEqual([0, "ok"]);
    expect((await together(["status"])).map((result) => result.json?.enabled)).toEqual(checkouts.map(() => true));

    for (const result of await together(["disable"])) expect(result.json, result.stdout + result.stderr).toMatchObject({ status: "ok", removed: true });
    expect((await together(["status"])).map((result) => result.json?.status)).toEqual(checkouts.map(() => "disabled"));
  }
}, 60_000);

test("eight enable commands started together in one checkout all report ok and leave it enabled", async () => {
  const { workspace } = await setup();
  const { brain } = workspace.checkout({ origin: ORIGIN });
  const enabled = await Promise.all(Array.from({ length: 8 }, () => brain(["enable"])));
  for (const result of enabled) expect(outcome(result), result.stdout + result.stderr).toEqual([0, "ok"]);
  expect((await brain(["status"])).json).toMatchObject({ status: "ok", enabled: true, repo: "github.com/acme/widgets" });
}, 30_000);

test("a settings file that names another checkout, or that Brain cannot read, is denied", async () => {
  const { fixture, workspace } = await setup();
  const other = workspace.checkout({ origin: ORIGIN });
  await enable(other.brain);
  const valid = JSON.parse(readFileSync(workspace.settingsFile(other.root), "utf8"));

  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  const planted = workspace.settingsFile(root);
  fixture.requests.length = 0;
  for (const [name, content] of [
    ["the root of another checkout", JSON.stringify(valid)],
    ["no root", JSON.stringify({ ...valid, root: undefined })],
    ["an unknown schema version", JSON.stringify({ ...valid, root, schemaVersion: 2 })],
    ["text that is not JSON", "{"],
    ["a JSON value that is not an object", JSON.stringify([root])],
    ["a file above the size bound", JSON.stringify({ ...valid, root, padding: "x".repeat(1024 * 1024) })],
  ]) {
    writeFileSync(planted, content);
    for (const command of [["status"], ["list"]]) {
      expect(outcome(await brain(command)), `${name}: ${command}`).toEqual([1, "denied"]);
    }
  }
  expect(fixture.requests).toEqual([]);

  // The same file with this checkout's own root is a valid setting, so the root decided above.
  writeFileSync(planted, JSON.stringify({ ...valid, root }));
  expect(outcome(await brain(["list"]))).toEqual([0, "ok"]);
}, 60_000);

test("a settings path inside the checkout is denied", async () => {
  const { fixture, workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  const env = { XDG_CONFIG_HOME: join(root, ".config") };
  expect(outcome(await brain(["enable"], { env }))).toEqual([1, "denied"]);
  expect(outcome(await brain(["status"], { env }))).toEqual([1, "denied"]);
  expect(outcome(await brain(["list"], { env }))).toEqual([1, "denied"]);
  expect(existsSync(join(root, ".config"))).toBe(false);

  // The directory of the settings files is outside, but it is a link into the checkout.
  const directory = dirname(workspace.settingsFile(root));
  mkdirSync(dirname(directory), { recursive: true });
  mkdirSync(join(root, "planted"));
  symlinkSync(join(root, "planted"), directory);
  expect(outcome(await brain(["enable"]))).toEqual([1, "denied"]);
  expect(outcome(await brain(["status"]))).toEqual([1, "denied"]);
  expect(readdirSync(join(root, "planted"))).toEqual([]);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("a settings location that cannot be written is unavailable, with a message that names it", async () => {
  const { fixture, workspace } = await setup();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  // A regular file stands where the directory of the settings files belongs.
  const directory = dirname(workspace.settingsFile(root));
  mkdirSync(dirname(directory), { recursive: true });
  writeFileSync(directory, "");
  const result = await brain(["enable"]);
  expect(outcome(result), result.stdout + result.stderr).toEqual([1, "unavailable"]);
  expect(result.json.message).toContain("Brain settings");
  expect(result.json.message).not.toContain("Unexpected failure");
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("a bare repository and a directory outside Git are unavailable", async () => {
  const { fixture, workspace } = await setup();
  const bare = scratch("pstack-brain-bare-");
  git(bare, workspace.env, "init", "-q", "--bare");
  const plain = scratch("pstack-brain-plain-");
  for (const directory of [bare, plain]) {
    const brain = workspace.brainIn(directory);
    expect(outcome(await brain(["enable", "--repo", "local/widgets"])), directory).toEqual([1, "unavailable"]);
    expect(outcome(await brain(["status"])), directory).toEqual([1, "unavailable"]);
    expect(outcome(await brain(["list"])), directory).toEqual([1, "unavailable"]);
  }
  expect(fixture.requests).toEqual([]);
}, 30_000);
