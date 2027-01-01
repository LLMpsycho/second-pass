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
//
// The directory itself is not trusted: a `.git` entry in it can name the common directory of any
// repository. The common directory is trusted, so it decides which working trees belong to it.
// The directory must also lie inside the working tree that Git reports: with `core.worktree` set,
// Git reports a registered working tree for a directory that is somewhere else.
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
  if (top === undefined) throw unavailable("Brain needs a working tree, and this directory is not inside one.");
  const worktree = realpathSync(top);
  const root = dirname(commonDir);
  const listed = git(root, readEnv, ["--git-dir", commonDir, "worktree", "list", "--porcelain", "-z"]);
  if (listed === undefined) {
    throw unavailable("Git could not list the worktrees of this repository. Brain needs Git 2.36 or later.");
  }
  if (!registeredWorktrees(listed).includes(worktree) || !isInside(worktree, real)) {
    throw denied("This directory is not the main checkout or a registered linked worktree of its repository.");
  }
  return { commonDir, root, worktree };
}

// The real paths in the output of `git worktree list --porcelain -z`. An entry whose directory
// is gone has no real path and matches nothing.
function registeredWorktrees(listed) {
  return listed.split("\0").filter((field) => field.startsWith("worktree ")).flatMap((field) => {
    try {
      return [realpathSync(field.slice("worktree ".length))];
    } catch {
      return [];
    }
  });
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

// One settings file per checkout, named by a digest of the checkout root. The directory is not
// named `brain`, so nothing named `brain/` appears anywhere.
function settingsPath({ readEnv, home }, { root, worktree }) {
  const configured = readEnv("XDG_CONFIG_HOME");
  const base = typeof configured === "string" && isAbsolute(configured) ? configured : join(home, ".config");
  const path = join(base, "pstack", "brain-checkouts", `${sha256(`${NAMESPACE}\n${root}`).slice(0, 32)}.json`);
  const target = realTarget(path);
  if (isInside(root, target) || isInside(worktree, target)) {
    throw denied("The Brain settings path is inside the checkout. Workspace content cannot enable Brain.");
  }
  return path;
}

// The setting of this checkout, or undefined when the operator has not enabled it. A file that
// Brain cannot read in full, or that names another root, gives no permission.
function readSetting(path, root) {
  try {
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info) return undefined;
    if (!info.isFile() || info.size > MAX_SETTINGS_BYTES) throw new Error("not a regular file under 1 MiB");
    const setting = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(setting) || setting.schemaVersion !== 1) throw new Error("unknown schema");
    if (setting.root !== root) throw new Error("another checkout");
    return setting;
  } catch {
    throw denied(`The Brain settings file ${path} is unreadable, has an unknown schema version, or names another checkout.`);
  }
}

// No writer shares a file with another checkout. A writer publishes one complete file with one
// rename, so a reader never sees a partial file. When two writers enable the same checkout, the
// last complete file stays.
function writeSetting(path, setting) {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(temporary, `${JSON.stringify(setting, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  } catch (error) {
    throw unwritable(path, error);
  }
}

// The operator has to repair a settings location that the file system refuses, so the message
// names the directory and the system's error code.
const unwritable = (path, error) =>
  unavailable(`The Brain settings directory ${dirname(path)} cannot be changed (${typeof error?.code === "string" ? error.code : "unknown error"}).`);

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
  const entry = readSetting(settingsPath({ readEnv, home }, checkout), root);
  if (entry === undefined) {
    throw disabled("Brain is not enabled for this checkout. The operator enables it with the brain CLI command: enable");
  }
  const origin = readOrigin(commonDir, readEnv);
  const bound = typeof entry.repo === "string" && (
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
  writeSetting(path, { schemaVersion: 1, root, ...entry });
  return scopeOf(checkout, entry.repo);
}

export function disableScope({ directory, readEnv, home }) {
  const checkout = locate(directory, readEnv);
  const { root } = checkout;
  const path = settingsPath({ readEnv, home }, checkout);
  try {
    rmSync(path);
    return { root, removed: true };
  } catch (error) {
    if (error.code !== "ENOENT") throw unwritable(path, error);
    return { root, removed: false };
  }
}

export function readProvenance({ directory, readEnv }) {
  const real = realpathSync(directory);
  return {
    branch: git(real, readEnv, ["symbolic-ref", "--quiet", "--short", "HEAD"]) || null,
    revision: git(real, readEnv, ["rev-parse", "--quiet", "--verify", "HEAD^{commit}"]) || null,
  };
}
