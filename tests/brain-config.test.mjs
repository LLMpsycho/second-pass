// The static self-hosted Hindsight profile: which configurations the brain CLI accepts, which it
// refuses before any request, and where the credential goes.
import { expect, onTestFinished, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFixture } from "./brain-fixture.mjs";
import { enabledCheckout, saveArgs } from "./brain-harness.mjs";
import { scratch } from "./scratch.mjs";

const setup = (options) => enabledCheckout({ makeDir: scratch, onFinish: onTestFinished, ...options });
const save = (brain, topic = "config") => brain(saveArgs({ topic, title: "Config" }), { input: "Body." });
const outcome = (result) => [result.status, result.json?.status];

test("a missing configuration file is unavailable", async () => {
  const { fixture, workspace, brain } = await setup();
  rmSync(workspace.env.HINDSIGHT_CONFIG);
  expect(outcome(await brain(["list"]))).toEqual([1, "unavailable"]);
  expect(outcome(await save(brain))).toEqual([1, "unavailable"]);
  expect(fixture.requests).toEqual([]);
});

test("the configuration in the home directory is read when HINDSIGHT_CONFIG is blank", async () => {
  const { fixture, workspace, brain } = await setup();
  mkdirSync(join(workspace.home, ".hindsight"));
  writeFileSync(join(workspace.home, ".hindsight", "coding-agent.json"), JSON.stringify({
    serverMode: "self-hosted", apiUrl: fixture.url, bankId: "home-bank",
  }));
  rmSync(workspace.env.HINDSIGHT_CONFIG);
  const status = await brain(["status"], { env: { HINDSIGHT_CONFIG: "" } });
  expect(status.json).toMatchObject({ status: "ok", bank: "home-bank", server: "reachable" });
  expect(outcome(await brain(["list"], { env: { HINDSIGHT_CONFIG: "relative/config.json" } }))).toEqual([1, "denied"]);
});

const refused = [
  ["malformed JSON", "{ not json"],
  ["a JSON value that is not an object", "[]"],
  ["a server mode other than self-hosted", { serverMode: "cloud" }],
  ["a missing server mode", { serverMode: undefined }],
  ["dynamic bank routing", { dynamicBankId: true }],
  ["a templated bank ID", { bankId: "{project}-brain" }],
  ["a blank bank ID", { bankId: " " }],
  ["a path to bank map", { mapPathToBank: { "/srv/app": "other-bank-value" } }],
  ["an opt-in only policy", { optInOnly: true }],
  ["a flag that is not a boolean", { disabled: "no" }],
  ["a token that is not a string", { apiToken: 12345 }],
  ["custom headers", { apiHeaders: { "x-api-key": "header-secret-value" } }],
  ["an API URL with credentials", { apiUrl: "http://user:url-secret-value@127.0.0.1:9" }],
  ["an API URL that is not HTTP", { apiUrl: "file:///etc/passwd" }],
  ["a harness override of the bank", { harnesses: { opencode: { bankId: "other-bank-value" } } }, ["harnesses", "bankId"]],
  ["a path override of the token", { paths: { "/srv/app": { apiToken: "path-secret-value" } } }, ["paths", "apiToken"]],
  ["a bank override of write access", { banks: { other: { writeTools: true } } }, ["banks", "writeTools"]],
  ["an override section that is not an object", { harnesses: "opencode" }],
];

for (const [name, config, named = []] of refused) {
  test(`${name} is denied before any request`, async () => {
    const { fixture, workspace, brain } = await setup();
    if (typeof config === "string") writeFileSync(workspace.env.HINDSIGHT_CONFIG, config);
    else workspace.configure(config);
    for (const result of [await brain(["list"]), await brain(["status"]), await save(brain)]) {
      expect(outcome(result), result.stdout).toEqual([1, "denied"]);
      expect(result.stdout + result.stderr).not.toMatch(/secret-value|other-bank-value/);
      for (const word of named) expect(result.json.message).toContain(word);
    }
    expect(fixture.requests).toEqual([]);
  }, 30_000);
}

test("an override section without a sensitive key is accepted", async () => {
  const { workspace, brain } = await setup();
  workspace.configure({ harnesses: { opencode: { autoRecall: false } }, paths: {}, banks: null });
  expect(outcome(await brain(["list"]))).toEqual([0, "ok"]);
  workspace.configure({
    harnesses: { opencode: { banks: { [workspace.bankId]: { autoRecall: false } }, paths: { "/srv/app": { retainSessions: false } } } },
  });
  expect((await brain(["status"])).json).toMatchObject({ status: "ok", writable: true });
  expect(outcome(await save(brain))).toEqual([0, "stored"]);
}, 30_000);

// The Hindsight plugin merges the banks and paths sections of a harness entry into the effective
// configuration, so an override there changes the bank, the access or the endpoint as well.
test("a sensitive override in the banks or paths section of a harness entry is denied", async () => {
  const { fixture, workspace, brain } = await setup();
  const overrides = [
    ["writeTools", false],
    ["disabled", true],
    ["bank", "other-bank-value"],
    ["apiUrl", "http://127.0.0.1:9/nested-secret-value"],
  ];
  for (const section of ["banks", "paths"]) {
    const entry = section === "banks" ? workspace.bankId : "/srv/nested-path-value";
    for (const [field, value] of overrides) {
      workspace.configure({ harnesses: { "nested-harness-value": { [section]: { [entry]: { [field]: value } } } } });
      for (const result of [await brain(["status"]), await save(brain, `nested-${section}-${field.toLowerCase()}`)]) {
        expect(outcome(result), `${section}.${field}: ${result.stdout}`).toEqual([1, "denied"]);
        for (const word of ["harnesses", section, field]) expect(result.json.message).toContain(word);
        expect(result.stdout + result.stderr).not.toMatch(/other-bank-value|nested-secret-value|nested-path-value|nested-harness-value/);
      }
    }
  }
  for (const [name, layer] of [
    ["a nested section that is not an object", { banks: "all" }],
    ["a nested entry that is not an object", { paths: { "/srv/app": true } }],
  ]) {
    workspace.configure({ harnesses: { opencode: layer } });
    expect(outcome(await brain(["list"])), name).toEqual([1, "denied"]);
  }
  expect(fixture.requests).toEqual([]);
}, 60_000);

test("a configured header command is denied and never runs", async () => {
  const { fixture, workspace, brain } = await setup();
  const marker = join(workspace.home, "command-ran");
  for (const command of [`touch ${marker}`, ["touch", marker]]) {
    workspace.configure({ apiHeadersCommand: command });
    expect(outcome(await brain(["list"]))).toEqual([1, "denied"]);
    expect(outcome(await save(brain))).toEqual([1, "denied"]);
  }
  expect(existsSync(marker)).toBe(false);
  expect(fixture.requests).toEqual([]);
}, 30_000);

test("disabled in the file denies a read and a write", async () => {
  const { fixture, workspace, brain } = await setup();
  workspace.configure({ disabled: true });
  expect(outcome(await brain(["list"]))).toEqual([1, "denied"]);
  expect(outcome(await save(brain))).toEqual([1, "denied"]);
  expect(fixture.requests).toEqual([]);
});

test("HINDSIGHT_DISABLED denies unless the file says disabled: false", async () => {
  const { fixture, workspace, brain } = await setup();
  const env = { HINDSIGHT_DISABLED: "1" };
  expect(outcome(await brain(["list"], { env }))).toEqual([1, "denied"]);
  expect(fixture.requests).toEqual([]);
  workspace.configure({ disabled: false });
  expect(outcome(await brain(["list"], { env }))).toEqual([0, "ok"]);
});

test("writeTools: false keeps reads and denies a save without a POST", async () => {
  const { fixture, workspace, brain } = await setup();
  workspace.configure({ writeTools: false });
  expect(outcome(await brain(["list"]))).toEqual([0, "ok"]);
  expect((await brain(["status"])).json).toMatchObject({ status: "ok", writable: false });
  expect(outcome(await save(brain))).toEqual([1, "denied"]);

  workspace.configure();
  expect((await brain(["status"])).json.writable).toBe(true);
  expect(outcome(await brain(saveArgs({ topic: "env", title: "Env" }), { input: "Body.", env: { HINDSIGHT_WRITE_TOOLS: "false" } })))
    .toEqual([1, "denied"]);
  expect(fixture.count("POST")).toBe(0);
}, 30_000);

test("a configuration file inside the checkout is denied", async () => {
  const { fixture, root, brain } = await setup();
  const inside = join(root, "hindsight.json");
  writeFileSync(inside, JSON.stringify({ serverMode: "self-hosted", apiUrl: fixture.url, bankId: "workspace-bank" }));
  expect(outcome(await brain(["list"], { env: { HINDSIGHT_CONFIG: inside } }))).toEqual([1, "denied"]);
  expect(fixture.requests).toEqual([]);
});

test("the token is apiToken, then the variable apiTokenEnv names, then HINDSIGHT_API_TOKEN", async () => {
  const { fixture, workspace, brain } = await setup();
  const env = { BRAIN_NAMED_TOKEN: "named-token", HINDSIGHT_API_TOKEN: "fallback-token" };
  const seen = async (config) => {
    fixture.requests.length = 0;
    workspace.configure(config);
    expect(outcome(await brain(["list"], { env }))).toEqual([0, "ok"]);
    expect(fixture.requests.length).toBeGreaterThan(0);
    return [...new Set(fixture.requests.map((request) => request.headers.authorization))];
  };
  expect(await seen({ apiToken: "file-token", apiTokenEnv: "BRAIN_NAMED_TOKEN" })).toEqual(["Bearer file-token"]);
  expect(await seen({ apiTokenEnv: "BRAIN_NAMED_TOKEN" })).toEqual(["Bearer named-token"]);
  expect(await seen({ apiTokenEnv: "BRAIN_UNSET_TOKEN" })).toEqual(["Bearer fallback-token"]);
  expect(await seen({})).toEqual(["Bearer fallback-token"]);

  fixture.requests.length = 0;
  expect(outcome(await brain(["list"]))).toEqual([0, "ok"]);
  expect(fixture.requests.length).toBeGreaterThan(0);
  expect(fixture.requests.filter((request) => "authorization" in request.headers)).toEqual([]);
}, 30_000);

test("the variable apiTokenEnv names is trimmed before it becomes the Bearer header", async () => {
  const { fixture, workspace, brain } = await setup();
  workspace.configure({ apiTokenEnv: "BRAIN_NAMED_TOKEN" });
  // A token read from a file into a variable often keeps its final newline.
  const result = await brain(["list"], { env: { BRAIN_NAMED_TOKEN: "  named-token\n" } });
  expect(outcome(result), result.stdout + result.stderr).toEqual([0, "ok"]);
  expect(fixture.requests.length).toBeGreaterThan(0);
  expect([...new Set(fixture.requests.map((request) => request.headers.authorization))]).toEqual(["Bearer named-token"]);
}, 30_000);

test("the token stays out of the output when the server answers 401 or 500", async () => {
  const { fixture, workspace, brain } = await setup();
  workspace.configure({ apiToken: "secret-token-value" });
  for (const [status, code] of [[401, "denied"], [500, "unavailable"]]) {
    fixture.switches.status = status;
    for (const result of [await brain(["list"]), await brain(["status"]), await save(brain)]) {
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).not.toContain("secret-token-value");
    }
    expect(outcome(await brain(["list"]))).toEqual([1, code]);
    expect(outcome(await save(brain))).toEqual([1, code]);
  }
  expect(fixture.requests.length).toBeGreaterThan(0);
  expect(fixture.requests.every((request) => request.headers.authorization === "Bearer secret-token-value")).toBe(true);
}, 30_000);

test("a redirect to another host is refused, and that host receives no request", async () => {
  const { fixture, workspace, brain } = await setup();
  const other = await startFixture();
  onTestFinished(() => other.close());
  workspace.configure({ apiToken: "secret-token-value" });
  fixture.switches.redirect = other.url;
  for (const result of [await brain(["list"]), await save(brain)]) {
    expect(outcome(result)).toEqual([1, "unavailable"]);
    expect(result.stdout + result.stderr).not.toContain("secret-token-value");
  }
  expect(fixture.requests.length).toBeGreaterThan(0);
  expect(other.requests).toEqual([]);
}, 30_000);
