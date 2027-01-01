// Which project a checkout belongs to, and whether Brain is on for it. Brain is on by default for
// a checkout whose origin names one GitHub repository. The operator's settings, outside every
// checkout, hold what the operator chose instead: on or off for one checkout, or off by default.
// A choice of on binds the checkout to a repository, and is verified against Git before each read
// or write. The raw origin URL never leaves this module: it can hold credentials.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

function settingsDirectory({ readEnv, home }) {
  const configured = readEnv("XDG_CONFIG_HOME");
  return join(typeof configured === "string" && isAbsolute(configured) ? configured : join(home, ".config"), "pstack");
}

// What applies to a checkout without a setting of its own. No file means on.
const defaultPath = (operator) => join(settingsDirectory(operator), "brain-default.json");

// One settings file per checkout, named by a digest of the checkout root. The directory is not
// named `brain`, so nothing named `brain/` appears anywhere.
const settingsPath = (operator, { root }) =>
  join(settingsDirectory(operator), "brain-checkouts", `${sha256(`${NAMESPACE}\n${root}`).slice(0, 32)}.json`);

function outsideCheckout(path, { root, worktree }) {
  const target = realTarget(path);
  if (isInside(root, target) || isInside(worktree, target)) {
    throw denied("The Brain settings path is inside the checkout. Workspace content cannot change the Brain settings.");
  }
  return path;
}

// True only when nothing is at the path and its nearest existing ancestor is a directory. A broken
// link, or a file where a directory belongs, can hide a choice of off, so it does not count.
function isAbsent(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return false;
  for (let current = dirname(path); ; current = dirname(current)) {
    if (lstatSync(current, { throwIfNoEntry: false })) return statSync(current).isDirectory();
    if (dirname(current) === current) return false;
  }
}

// The setting of one checkout, or the default when `root` is undefined. The result is undefined
// when the operator made no choice. A file that Brain cannot read in full, or that names another
// root, gives no permission: it may hold a choice of off.
function readSetting(path, root) {
  try {
    if (isAbsent(path)) return undefined;
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_SETTINGS_BYTES) throw new Error("not a regular file under 1 MiB");
    const setting = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(setting) || setting.schemaVersion !== 1) throw new Error("unknown schema");
    if (setting.root !== root) throw new Error("another checkout");
    if (setting.enabled !== undefined && typeof setting.enabled !== "boolean") throw new Error("enabled is not true or false");
    return setting;
  } catch {
    throw denied(`The Brain settings file ${path} is unreadable, holds an unknown value, or names another checkout.`);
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

function scopeOf({ root, worktree }, repo, enabledBy) {
  const project = repo.slice(repo.lastIndexOf("/") + 1);
  return {
    root,
    worktree,
    repo,
    project,
    enabledBy,
    repoDigest: sha256(`${NAMESPACE}\n${repo}`).slice(0, 24),
    tags: [`project:${project}`, `repo:${repo}`, "pstack:brain"],
  };
}

export function resolveScope({ directory, readEnv, home }) {
  const checkout = locate(directory, readEnv);
  const { root, commonDir } = checkout;
  const operator = { readEnv, home };
  const entry = readSetting(outsideCheckout(settingsPath(operator, checkout), checkout), root);
  if (entry?.enabled === false) {
    throw disabled("The operator turned Brain off for this checkout. The brain CLI command enable turns it on.");
  }
  const origin = readOrigin(commonDir, readEnv);
  if (entry === undefined) {
    const fallback = readSetting(outsideCheckout(defaultPath(operator), checkout));
    if (fallback && fallback.enabled !== true) {
      throw disabled("The operator turned Brain off by default. The brain CLI command enable turns it on for this checkout.");
    }
    if (!origin.repo) {
      throw disabled("Brain is off, because the origin of this checkout does not name one GitHub repository. The operator can name it with the brain CLI command: enable --repo <repo>");
    }
    return scopeOf(checkout, origin.repo, "default");
  }
  const bound = typeof entry.repo === "string" && (
    entry.binding === "origin"
      ? origin.repo === entry.repo
      : entry.binding === "explicit" && EXPLICIT_KEY.test(entry.repo) && origin.repo === undefined && origin.digest === entry.origin
  );
  if (!bound) {
    throw denied("The origin of this checkout does not match the repository Brain was enabled for. The operator can run enable again to authorize it.");
  }
  return scopeOf(checkout, entry.repo, "checkout");
}

export function enableScope({ directory, readEnv, home, repo }) {
  const checkout = locate(directory, readEnv);
  const { root, commonDir } = checkout;
  const path = outsideCheckout(settingsPath({ readEnv, home }, checkout), checkout);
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
  return { ...scopeOf(checkout, entry.repo, "checkout"), settings: path };
}

export function disableScope({ directory, readEnv, home }) {
  const checkout = locate(directory, readEnv);
  const { root } = checkout;
  const settings = outsideCheckout(settingsPath({ readEnv, home }, checkout), checkout);
  writeSetting(settings, { schemaVersion: 1, root, enabled: false });
  return { root, settings };
}

// Sets what applies to every checkout where the operator made no choice.
export function setDefault({ readEnv, home }, enabled) {
  const settings = defaultPath({ readEnv, home });
  writeSetting(settings, { schemaVersion: 1, enabled });
  return { settings };
}

export function readProvenance({ directory, readEnv }) {
  const real = realpathSync(directory);
  return {
    branch: git(real, readEnv, ["symbolic-ref", "--quiet", "--short", "HEAD"]) || null,
    revision: git(real, readEnv, ["rev-parse", "--quiet", "--verify", "HEAD^{commit}"]) || null,
  };
}
