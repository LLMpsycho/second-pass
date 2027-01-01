// Shared setup for the Brainmaxxing tests and the manual contract script. It imports nothing
// from bun:test: the caller passes the function that makes a temporary directory.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFixture } from "./brain-fixture.mjs";

const scripts = fileURLToPath(new URL("../plugins/pstack/skills/brain/scripts/", import.meta.url));
export const checkoutCli = join(scripts, "brain.mjs");
export const ORIGIN = "git@github.com:Acme/Widgets.git";
export const TAGS = ["project:widgets", "repo:github.com/acme/widgets", "pstack:brain"];

export const brainModule = (name) => import(pathToFileURL(join(scripts, name)).href);

// A version manager's `node` shim finds its runtime through HOME, and every child here gets a
// scratch HOME. With a shim on PATH the child would try to download Node into that directory.
// So the real binary is resolved once, in the caller's own environment.
const node = process.versions.bun
  ? spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout?.trim() || "node"
  : process.execPath;

// The child sees only these variables, so no HINDSIGHT_* or GIT_* value from the caller's shell
// reaches it, and it can read neither the operator's Hindsight configuration nor their settings.
export function isolatedEnv(home, extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    HINDSIGHT_CONFIG: join(home, "hindsight.json"),
    ...extra,
  };
}

// Where the setting of one checkout lives. A test that inspects the file or plants a bad one
// takes the path from here, so the tests state the path rule once.
export function settingsFile(configHome, root) {
  const digest = createHash("sha256").update(`pstack.brain.v1\n${root}`, "utf8").digest("hex").slice(0, 32);
  return join(configHome, "pstack", "brain-checkouts", `${digest}.json`);
}

export function git(cwd, env, ...args) {
  const identity = ["-c", "user.name=pstack", "-c", "user.email=pstack@example.invalid", "-c", "commit.gpgsign=false"];
  const result = spawnSync("git", [...identity, ...args], { cwd, env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  return result.stdout.trim();
}

// Asynchronous on purpose: the fixture server runs in the caller's process, and a synchronous
// spawn would stop it from answering the child.
export function runCli(cli, args, { cwd, env, input = "" }) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, [cli, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (status) => {
      const bytes = Buffer.concat(stdout);
      const text = bytes.toString("utf8");
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      resolve({ status, bytes, stdout: text, stderr: Buffer.concat(stderr).toString("utf8"), json });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export function saveArgs({ kind = "note", topic, title, sources = [], supersedes = [], attempt, provenance = false }) {
  return [
    "save", "--kind", kind, "--topic", topic, "--title", title,
    ...sources.flatMap((source) => ["--source", source]),
    ...supersedes.flatMap((id) => ["--supersedes", id]),
    ...(attempt === undefined ? [] : ["--attempt", String(attempt)]),
    ...(provenance ? ["--provenance"] : []),
  ];
}

// One operator home (Hindsight configuration and Brain settings) with any number of checkouts.
export function createWorkspace({ makeDir, apiUrl, bankId = "pstack-brain-test", cli = checkoutCli }) {
  const home = realpathSync(makeDir("pstack-brain-home-"));
  const env = isolatedEnv(home);
  const configure = (config = {}) => {
    writeFileSync(env.HINDSIGHT_CONFIG, JSON.stringify({ serverMode: "self-hosted", apiUrl, bankId, ...config }));
  };
  configure();
  const brainIn = (cwd) => (args, { input = "", env: extra = {} } = {}) => runCli(cli, args, { cwd, env: { ...env, ...extra }, input });
  const checkout = ({ origin, directory } = {}) => {
    const root = directory ?? realpathSync(makeDir("pstack-brain-repo-"));
    mkdirSync(root, { recursive: true });
    git(root, env, "init", "-q");
    if (origin) git(root, env, "remote", "add", "origin", origin);
    return { root, brain: brainIn(root) };
  };
  // What a module gets instead of the environment: a read of one variable by name.
  const readEnv = (name) => env[name];
  return { home, env, readEnv, bankId, configure, checkout, brainIn, settingsFile: (root) => settingsFile(env.XDG_CONFIG_HOME, root) };
}

// A fixture server, a home, and one enabled checkout of the Acme/Widgets project.
export async function enabledCheckout({ makeDir, onFinish, origin = ORIGIN, ...options }) {
  const fixture = await startFixture();
  onFinish(() => fixture.close());
  const workspace = createWorkspace({ makeDir, apiUrl: fixture.url, ...options });
  const { root, brain } = workspace.checkout({ origin });
  const enabled = await brain(["enable"]);
  if (enabled.status !== 0) throw new Error(`enable failed: ${enabled.stdout}${enabled.stderr}`);
  return { fixture, workspace, root, brain, bankId: workspace.bankId };
}

// Puts a record that passes verification straight into the fixture, as an earlier save would have.
export async function seedRecord(fixture, workspace, root, fields, { createdAt, mutate } = {}) {
  const { resolveScope } = await brainModule("repo-scope.mjs");
  const { buildRevision } = await brainModule("record.mjs");
  const scope = resolveScope({ directory: root, readEnv: workspace.readEnv, home: workspace.home });
  const revision = buildRevision(scope, { kind: "note", sources: [], supersedes: [], provenance: null, ...fields });
  const document = { id: revision.id, text: revision.text, tags: scope.tags, metadata: { ...revision.metadata }, createdAt };
  mutate?.(document);
  fixture.seed(workspace.bankId, document);
  return document.id;
}
