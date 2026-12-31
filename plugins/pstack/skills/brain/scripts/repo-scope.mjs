// Which project a checkout belongs to, and whether the operator enabled Brain for it. The
// binding lives in the operator's settings, outside every checkout, and is verified against Git
// before each read or write. The raw origin URL never leaves this module: it can hold credentials.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { denied, disabled, invalid, unavailable } from "./brain-error.mjs";

const NAMESPACE = "pstack.brain.v1";
const MAX_SETTINGS_BYTES = 1024 * 1024;
const EXPLICIT_KEY = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)+$/;
const SCP_LIKE = /^(?:[^@/:\s]+@)?([^@/:\s]+):(?!\/)(.+)$/;
const GITHUB_PATH = /^\/?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/*$/;
const PORTS = { "ssh:": ["", "22", "443"], "https:": [""], "git:": ["", "9418"] };

const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export function isInside(root, target) {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

// The Git child gets only these variables, and only those that are set. An inherited GIT_*
// variable could point Git at another repository, and no credential of the caller reaches Git.
const GIT_ENVIRONMENT = [
  "PATH", "HOME", "XDG_CONFIG_HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SYSTEMROOT", "APPDATA", "LOCALAPPDATA",
  "PROGRAMDATA", "PATHEXT", "TMPDIR", "TEMP", "TMP",
];

function git(cwd, readEnv, args) {
  const allowed = Object.fromEntries(GIT_ENVIRONMENT.map((name) => [name, readEnv(name)]).filter(([, value]) => value !== undefined));
  try {
    return execFileSync("git", args, { cwd, env: allowed, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 })
      .replace(/\r?\n$/, "");
  } catch (error) {
    if (error.code === "ENOENT") throw unavailable("Git is required and was not found on PATH.");
    return undefined;
  }
}

// A linked worktree shares the common directory of its main checkout, so it resolves to the same
// root and inherits that checkout's binding. `worktree` is the directory the session edits, which
// differs from `root` only in a linked worktree.
function locate(directory, readEnv) {
  let real;
  try {
    real = typeof directory === "string" && isAbsolute(directory) ? realpathSync(directory) : undefined;
  } catch {
    real = undefined;
  }
  if (!real || !statSync(real).isDirectory()) throw unavailable("The working directory must be an existing absolute path.");
  const output = git(real, readEnv, ["rev-parse", "--git-common-dir"]);
  if (output === undefined) throw unavailable("Brain needs a Git checkout, and this directory is not inside one.");
  const commonDir = realpathSync(resolve(real, output));
  if (basename(commonDir) !== ".git") {
    throw unavailable("Brain supports a normal checkout and its linked worktrees, not a bare repository or a submodule.");
  }
  const top = git(real, readEnv, ["rev-parse", "--show-toplevel"]);
  return { commonDir, root: dirname(commonDir), worktree: top === undefined ? real : realpathSync(top) };
}

function githubKey(raw) {
  let protocol = "ssh:";
  let host;
  let path;
  const scp = raw.includes("://") ? null : SCP_LIKE.exec(raw);
  if (scp) {
    [, host, path] = scp;
  } else {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return undefined;
    }
    if (!PORTS[url.protocol]?.includes(url.port) || url.search || url.hash) return undefined;
    ({ protocol, hostname: host, pathname: path } = url);
  }
  const hosts = protocol === "ssh:" ? ["github.com", "ssh.github.com"] : ["github.com"];
  const match = GITHUB_PATH.exec(path);
  if (!hosts.includes(host.toLowerCase()) || !match || [".", ".."].includes(match[1]) || [".", ".."].includes(match[2])) return undefined;
  return `github.com/${match[1]}/${match[2]}`.toLowerCase();
}

function withoutUserinfo(raw) {
  try {
    const url = new URL(raw);
    if (url.host) {
      url.username = "";
      url.password = "";
      return url.href;
    }
  } catch {
    // Not a URL: an scp-like address or a path.
  }
  return raw.replace(/^[^@/:\s]+@(?=[^@/:\s]+:)/, "");
}

// `repo` is set only when origin names exactly one GitHub repository. `digest` lets an explicit
// binding notice a later change of origin without storing the URL.
function readOrigin(commonDir, readEnv) {
  const output = git(dirname(commonDir), readEnv, ["--git-dir", commonDir, "config", "--get-all", "remote.origin.url"]) ?? "";
  const urls = [...new Set(output.split(/\r?\n/).filter((line) => line.trim() !== ""))];
  return {
    repo: urls.length === 1 ? githubKey(urls[0]) : undefined,
    digest: urls.length === 0 ? "none" : `sha256:${sha256(urls.map(withoutUserinfo).sort().join("\n"))}`,
  };
}

// The real path of a file that may not exist yet: its deepest existing ancestor decides.
function realTarget(path) {
  const missing = [];
  for (let current = resolve(path); ; current = dirname(current)) {
    try {
      return join(realpathSync(current), ...missing);
    } catch {
      if (dirname(current) === current) return path;
      missing.unshift(basename(current));
    }
  }
}

function settingsPath({ readEnv, home }, { root, worktree }) {
  const configured = readEnv("XDG_CONFIG_HOME");
  const base = typeof configured === "string" && isAbsolute(configured) ? configured : join(home, ".config");
  const path = join(base, "pstack", "brain.json");
  const target = realTarget(path);
  if (isInside(root, target) || isInside(worktree, target)) {
    throw denied("The Brain settings path is inside the checkout. Workspace content cannot enable Brain.");
  }
  return path;
}

function readSettings(path) {
  try {
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info) return { checkouts: {}, text: undefined };
    if (!info.isFile() || info.size > MAX_SETTINGS_BYTES) throw new Error("not a regular file under 1 MiB");
    const text = readFileSync(path, "utf8");
    const settings = JSON.parse(text);
    if (!isObject(settings) || settings.schemaVersion !== 1 || !isObject(settings.checkouts)) throw new Error("unknown schema");
    return { checkouts: settings.checkouts, text };
  } catch {
    throw denied(`The Brain settings file ${path} is unreadable or has an unknown schema version.`);
  }
}

// Each writer publishes a complete file by rename, so a reader never sees a partial file and a
// killed writer leaves no lock behind. A rename cannot be made conditional, so two writers that
// overlap can each replace the other's file. A writer therefore returns only after it has read
// the published file and found its own change there, and it publishes again when the change is
// missing. This is not mutual exclusion: a change is still lost when another writer read the
// file before this writer's rename and renames after this writer's confirming read. Three
// attempts bound the work, and a writer that uses them all reports `unavailable`.
function updateSettings(path, change) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const render = (checkouts) => `${JSON.stringify({ schemaVersion: 1, checkouts: change(checkouts) }, null, 2)}\n`;
  const holdsChange = (settings) => render(settings.checkouts) === settings.text;
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = readSettings(path);
    if (holdsChange(before)) return;
    const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      writeFileSync(temporary, render(before.checkouts), { mode: 0o600, flag: "wx" });
      if (readSettings(path).text !== before.text) continue;
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
    if (holdsChange(readSettings(path))) return;
  }
  throw unavailable("The Brain settings file kept changing during the update. Run the command again.");
}

function scopeOf({ root, worktree }, repo) {
  const project = repo.slice(repo.lastIndexOf("/") + 1);
  return {
    root,
    worktree,
    repo,
    project,
    repoDigest: sha256(`${NAMESPACE}\n${repo}`).slice(0, 24),
    tags: [`project:${project}`, `repo:${repo}`, "pstack:brain"],
  };
}

export function resolveScope({ directory, readEnv, home }) {
  const checkout = locate(directory, readEnv);
  const { root, commonDir } = checkout;
  const entry = readSettings(settingsPath({ readEnv, home }, checkout)).checkouts[root];
  if (entry === undefined) {
    throw disabled("Brain is not enabled for this checkout. The operator enables it with the brain CLI command: enable");
  }
  const origin = readOrigin(commonDir, readEnv);
  const bound = isObject(entry) && typeof entry.repo === "string" && (
    entry.binding === "origin"
      ? origin.repo === entry.repo
      : entry.binding === "explicit" && EXPLICIT_KEY.test(entry.repo) && origin.repo === undefined && origin.digest === entry.origin
  );
  if (!bound) {
    throw denied("The origin of this checkout does not match the repository Brain was enabled for. The operator can run enable again to authorize it.");
  }
  return scopeOf(checkout, entry.repo);
}

export function enableScope({ directory, readEnv, home, repo }) {
  const checkout = locate(directory, readEnv);
  const { root, commonDir } = checkout;
  const path = settingsPath({ readEnv, home }, checkout);
  const origin = readOrigin(commonDir, readEnv);
  let entry;
  if (origin.repo) {
    if (repo !== undefined && repo !== origin.repo) {
      throw invalid("--repo differs from the repository that origin names. Omit --repo for this checkout.");
    }
    entry = { repo: origin.repo, binding: "origin" };
  } else {
    if (repo === undefined) {
      throw invalid("The origin of this checkout does not name one GitHub repository. Pass --repo <repo>, for example --repo github.com/owner/name.");
    }
    if (typeof repo !== "string" || repo.length > 200 || !EXPLICIT_KEY.test(repo)) {
      throw invalid("--repo must be lower-case and have two or more segments, such as github.com/owner/name, 200 characters at most.");
    }
    entry = { repo, binding: "explicit", origin: origin.digest };
  }
  updateSettings(path, (checkouts) => ({ ...checkouts, [root]: entry }));
  return scopeOf(checkout, entry.repo);
}

export function disableScope({ directory, readEnv, home }) {
  const checkout = locate(directory, readEnv);
  const { root } = checkout;
  const path = settingsPath({ readEnv, home }, checkout);
  if (!Object.hasOwn(readSettings(path).checkouts, root)) return { root, removed: false };
  updateSettings(path, ({ [root]: removed, ...rest }) => rest);
  return { root, removed: true };
}

export function readProvenance({ directory, readEnv }) {
  const real = realpathSync(directory);
  return {
    branch: git(real, readEnv, ["symbolic-ref", "--quiet", "--short", "HEAD"]) || null,
    revision: git(real, readEnv, ["rev-parse", "--quiet", "--verify", "HEAD^{commit}"]) || null,
  };
}
