// Brain is on by default, and what the operator can choose instead.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  expect(await enable(brain)).toMatchObject({ enabled: true, repo: "github.com/acme/widgets", project: "widgets", tags: TAGS });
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

  expect((await anywhere(["disable", "--default"])).json).toEqual({ status: "ok", default: "off" });
  expect(await expectOff(plain.brain)).toContain("enable");
  expect(fixture.requests).toEqual([]);
  expect((await chosen.brain(["status"])).json).toMatchObject({ status: "ok", enabledBy: "checkout" });

  for (let round = 0; round < 2; round++) {
    expect((await anywhere(["enable", "--default"])).json).toEqual({ status: "ok", default: "on" });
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
