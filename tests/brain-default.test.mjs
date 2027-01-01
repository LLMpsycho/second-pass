// Brain is on by default, and what the operator can choose instead.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, ORIGIN, TAGS } from "./brain-harness.mjs";
import { emptyWorkspace, enable, expectOff, outcome, storedId } from "./brain-setup.mjs";
import { scratch } from "./scratch.mjs";

test("a checkout of a GitHub repository is on without any command, and no read or save writes a setting", async () => {
  const { workspace } = await emptyWorkspace();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  expect((await brain(["status"])).json).toMatchObject({
    status: "ok", enabled: true, enabledBy: "default", repo: "github.com/acme/widgets", project: "widgets", tags: TAGS,
    bank: workspace.bankId, writable: true, server: "reachable", records: 0, complete: true,
  });
  const id = await storedId(brain, "first", "Saved without an enable command.");
  expect((await brain(["get", id, "--text"])).stdout).toBe("Saved without an enable command.");
  expect(existsSync(dirname(workspace.settingsFile(root)))).toBe(false);
}, 30_000);

test("disable turns one checkout off without a request, and enable turns it on again", async () => {
  const { fixture, workspace } = await emptyWorkspace();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  const other = workspace.checkout({ origin: ORIGIN });
  for (let round = 0; round < 2; round++) {
    expect((await brain(["disable"])).json).toMatchObject({ status: "ok", enabled: false, root });
  }
  expect(await expectOff(brain)).toContain("enable");
  expect(fixture.requests).toEqual([]);
  expect((await other.brain(["status"])).json).toMatchObject({ status: "ok", enabledBy: "default" });

  fixture.requests.length = 0;
  expect(await enable(brain)).toMatchObject({
    enabled: true, repo: "github.com/acme/widgets", project: "widgets", tags: TAGS, settings: workspace.settingsFile(root),
  });
  expect(fixture.requests).toEqual([]);
  expect((await brain(["status"])).json).toMatchObject({ status: "ok", enabled: true, enabledBy: "checkout" });

  const settings = workspace.settingsFile(root);
  expect(statSync(settings).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(settings)).mode & 0o777).toBe(0o700);
  expect(readFileSync(settings, "utf8")).toBe(
    `${JSON.stringify({ schemaVersion: 1, root, repo: "github.com/acme/widgets", binding: "origin" }, null, 2)}\n`,
  );
}, 30_000);

test("disable --default turns off every checkout without its own choice, and enable --default turns them on", async () => {
  const { fixture, workspace } = await emptyWorkspace();
  const plain = workspace.checkout({ origin: ORIGIN });
  const chosen = workspace.checkout({ origin: "https://github.com/acme/chosen" });
  const refused = workspace.checkout({ origin: "https://github.com/acme/refused" });
  await enable(chosen.brain);
  expect((await refused.brain(["disable"])).status).toBe(0);
  // The default belongs to the operator, not to a checkout, so the command runs anywhere.
  const anywhere = workspace.brainIn(scratch("pstack-brain-plain-"));

  const settings = join(workspace.env.XDG_CONFIG_HOME, "pstack", "brain-default.json");
  expect((await anywhere(["disable", "--default"])).json).toEqual({ status: "ok", default: "off", settings });
  expect(await expectOff(plain.brain)).toContain("enable");
  expect(fixture.requests).toEqual([]);
  expect((await chosen.brain(["status"])).json).toMatchObject({ status: "ok", enabledBy: "checkout" });

  for (let round = 0; round < 2; round++) {
    expect((await anywhere(["enable", "--default"])).json).toEqual({ status: "ok", default: "on", settings });
  }
  expect((await plain.brain(["status"])).json).toMatchObject({ status: "ok", enabledBy: "default" });
  await expectOff(refused.brain);
  expect((await anywhere(["enable", "--default", "--repo", "local/widgets"])).status).toBe(2);
}, 30_000);

test("a default setting that Brain cannot read is denied, and it does not turn Brain on", async () => {
  const { fixture, workspace } = await emptyWorkspace();
  const { brain } = workspace.checkout({ origin: ORIGIN });
  expect((await brain(["disable", "--default"])).status).toBe(0);
  const file = join(workspace.env.XDG_CONFIG_HOME, "pstack", "brain-default.json");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ schemaVersion: 1, enabled: false });
  for (const content of ["{", "[]", JSON.stringify({ schemaVersion: 2, enabled: true }), JSON.stringify({ schemaVersion: 1, enabled: "no" })]) {
    writeFileSync(file, content);
    expect(outcome(await brain(["status"])), content).toEqual([1, "denied"]);
  }
  writeFileSync(file, JSON.stringify({ schemaVersion: 1 }));
  await expectOff(brain);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("without an operator's choice, a checkout where Brain cannot work is off, and the message says why", async () => {
  const { fixture, workspace } = await emptyWorkspace();
  for (const origin of [undefined, "https://gitlab.com/acme/widgets.git", "/srv/git/widgets.git"]) {
    expect(await expectOff(workspace.checkout({ origin }).brain, String(origin))).toContain("--repo");
  }
  const { brain } = workspace.checkout({ origin: ORIGIN });
  for (const [config, named] of [
    [{ serverMode: "cloud" }, "serverMode"],
    [{ disabled: true }, "disabled"],
    [{ optInOnly: true }, "optInOnly"],
  ]) {
    workspace.configure(config);
    expect(await expectOff(brain, named)).toContain(named);
  }
  rmSync(workspace.env.HINDSIGHT_CONFIG);
  expect(await expectOff(brain)).toContain("No Hindsight configuration file");
  expect(fixture.requests).toEqual([]);

  // An operator who chose Brain for this checkout gets the error itself.
  await enable(brain);
  expect(outcome(await brain(["status"]))).toEqual([1, "unavailable"]);
  workspace.configure({ disabled: true });
  expect(outcome(await brain(["status"]))).toEqual([1, "denied"]);
}, 60_000);

test("without an operator's choice, the records follow the origin of the checkout", async () => {
  const { workspace } = await emptyWorkspace();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  const id = await storedId(brain, "origin", "Written for Acme.");
  git(root, workspace.env, "remote", "set-url", "origin", "git@github.com:Mallory/Widgets.git");
  expect((await brain(["list"])).json).toMatchObject({ status: "ok", topics: [] });
  expect(outcome(await brain(["get", id]))).toEqual([1, "invalid"]);
}, 30_000);

test("a setting behind a broken link, or under a path that is not a directory, is denied", async () => {
  for (const [name, breakSettings] of [
    ["the settings directory is a broken link", ({ directory }) => {
      renameSync(directory, `${directory}-moved`);
      symlinkSync(`${directory}-gone`, directory);
    }],
    ["the default setting is a broken link", ({ file, directory }) => {
      rmSync(file);
      symlinkSync(join(directory, "gone.json"), file);
    }],
    ["the setting of the checkout is a broken link", ({ own, directory }) => {
      mkdirSync(dirname(own), { recursive: true });
      symlinkSync(join(directory, "gone.json"), own);
    }],
    ["a file stands where the settings directory belongs", ({ directory }) => {
      rmSync(directory, { recursive: true });
      writeFileSync(directory, "");
    }],
  ]) {
    const { fixture, workspace } = await emptyWorkspace();
    const { root, brain } = workspace.checkout({ origin: ORIGIN });
    expect((await brain(["disable", "--default"])).status).toBe(0);
    const directory = join(workspace.env.XDG_CONFIG_HOME, "pstack");
    breakSettings({ directory, file: join(directory, "brain-default.json"), own: workspace.settingsFile(root) });
    for (const command of [["status"], ["list"]]) expect(outcome(await brain(command)), `${name}: ${command}`).toEqual([1, "denied"]);
    expect(fixture.requests, name).toEqual([]);
  }
}, 60_000);

test("a default setting that is a link into the checkout is denied", async () => {
  const { fixture, workspace } = await emptyWorkspace();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  const planted = join(root, "default.json");
  writeFileSync(planted, JSON.stringify({ schemaVersion: 1, enabled: true }));
  const directory = join(workspace.env.XDG_CONFIG_HOME, "pstack");
  mkdirSync(directory, { recursive: true });
  symlinkSync(planted, join(directory, "brain-default.json"));
  expect(outcome(await brain(["status"]))).toEqual([1, "denied"]);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("disable in a linked worktree turns off the main checkout too", async () => {
  const { fixture, workspace } = await emptyWorkspace();
  const { root, brain } = workspace.checkout({ origin: ORIGIN });
  git(root, workspace.env, "commit", "-q", "--allow-empty", "-m", "initial");
  const linked = join(scratch("pstack-brain-linked-"), "feature");
  git(root, workspace.env, "worktree", "add", "-q", "-b", "feature", linked);
  expect((await workspace.brainIn(linked)(["disable"])).json).toMatchObject({ enabled: false, root, settings: workspace.settingsFile(root) });
  await expectOff(workspace.brainIn(linked));
  await expectOff(brain);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("the message for an origin outside GitHub holds no credential of that origin", async () => {
  const { workspace } = await emptyWorkspace();
  const { brain } = workspace.checkout({ origin: "https://url-user:url-secret-value@gitlab.com/acme/widgets.git" });
  const result = await brain(["status"]);
  expect(result.json).toMatchObject({ status: "disabled" });
  expect(result.stdout + result.stderr).not.toMatch(/url-user|url-secret-value|gitlab/);
}, 30_000);
