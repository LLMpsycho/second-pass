import { execFileSync } from "node:child_process";
import {
  lstatSync, mkdirSync, mkdtempSync, opendirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const start = "<!-- pstack:brain:start -->";
const end = "<!-- pstack:brain:end -->";
const maxIndexBytes = 1024 * 1024;
const maxEntries = 5000;

function metadata(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function readIndex(path) {
  const info = metadata(path);
  if (!info) return undefined;
  if (!info.isFile() || info.size > maxIndexBytes) throw new Error("brain/index.md must be a regular file under 1 MiB.");
  return readFileSync(path, "utf8");
}

function managedRange(text) {
  const markers = [];
  let fence;
  let offset = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) {
        fence = undefined;
      }
    } else if (delimiter) {
      fence = delimiter[1];
    } else if (line === start || line === end) {
      markers.push({ line, offset });
    }
    offset += raw.length + 1;
  }
  if (!markers.length) return undefined;
  if (markers.length !== 2 || markers[0].line !== start || markers[1].line !== end) {
    throw new Error("Repair the pstack markers in brain/index.md before continuing.");
  }
  const contents = text.slice(markers[0].offset + start.length, markers[1].offset);
  if (!/^\r?\n## Vault notes\r?\n/.test(contents)) {
    throw new Error("The managed section in brain/index.md must start with the Vault notes heading.");
  }
  return [markers[0].offset, markers[1].offset + end.length];
}

function renderIndex(vault) {
  let count = 0;
  const notes = [];
  const pending = [""];
  while (pending.length) {
    const relative = pending.pop();
    const directory = opendirSync(join(vault, relative));
    try {
      for (let entry; (entry = directory.readSync()); ) {
        if (++count > maxEntries) throw new Error(`The vault exceeds the ${maxEntries}-entry scan limit.`);
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const path = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) pending.push(path);
        if (entry.isFile() && path !== "index.md" && entry.name.endsWith(".md")) notes.push(path);
      }
    } finally {
      directory.closeSync();
    }
  }
  const links = notes.sort().map((path) => {
    const label = path.replace(/[\r\n]/g, " ").replace(/[\\[\]`*_<>]/g, "\\$&");
    const url = path.split("/").map((part) => encodeURIComponent(part).replace(/[()]/g, (char) => char === "(" ? "%28" : "%29")).join("/");
    return `- [${label}](${url})`;
  });
  return ["## Vault notes", "", ...(links.length ? links : ["No notes yet."])].join("\n");
}

function publish(vault, index, before, next) {
  const directory = mkdtempSync(join(vault, ".pstack-index-"));
  const temp = join(directory, "index.md");
  try {
    writeFileSync(temp, next, { mode: 0o600, flag: "wx" });
    if (readIndex(index) !== before) return false;
    renameSync(temp, index);
    return true;
  } finally {
    if (metadata(temp)) unlinkSync(temp);
    rmdirSync(directory);
  }
}

function update({ command, vault, index }) {
  // Each writer publishes atomically and checks the result against the current notes.
  // A killed writer cannot block a later refresh with a shared lock.
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = readIndex(index);
    const text = previous ?? "# Brain\n";
    const range = managedRange(text);
    if (!range && command !== "init") throw new Error("Vault not enabled. Run init first.");
    const listing = renderIndex(vault);
    const section = `${start}\n${listing}\n${end}`;
    const next = range
      ? `${text.slice(0, range[0])}${section}${text.slice(range[1])}`
      : `${text}${text.endsWith("\n") ? "\n" : "\n\n"}${section}\n`;
    if (next === text && readIndex(index) === previous) return;
    if (!managedRange(next)) throw new Error("Close the fenced code block in brain/index.md before enabling the vault.");
    if (Buffer.byteLength(next) > maxIndexBytes) throw new Error("The new brain/index.md exceeds 1 MiB.");
    if (publish(vault, index, previous, next) && renderIndex(vault) === listing) return;
  }
  throw new Error("Vault contents changed during the update. Run sync again.");
}

function worktree(cwd) {
  const directory = realpathSync(cwd);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const output = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: directory, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
  });
  const root = realpathSync(output.replace(/\r?\n$/, ""));
  if (!isInside(root, directory)) throw new Error("Git worktree does not contain the current directory.");
  return root;
}

function isInside(root, target) {
  const path = relative(root, target);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

export function syncAfterEdit(cwd, path) {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || typeof path !== "string" || !path.endsWith(".md")) return;
  const target = resolve(cwd, path);
  if (!target.split(sep).includes("brain")) return;
  let root;
  try {
    root = worktree(cwd);
  } catch {
    return;
  }
  const vault = join(root, "brain");
  const index = join(vault, "index.md");
  if (!isInside(vault, target) || target === index) return;
  if (!metadata(vault)?.isDirectory()) return;
  if (!managedRange(readIndex(index) ?? "")) return;
  update({ command: "sync", vault, index });
}

export function runVault(args) {
  const [command] = args;
  const help = "Usage: node vault.mjs <init|list|check|sync> (run inside the project worktree)";
  if (args.length === 1 && command === "--help") return console.log(help);
  if (args.length !== 1 || !["init", "list", "check", "sync"].includes(command)) throw new Error(help);
  const root = worktree(process.cwd());
  const vault = join(root, "brain");
  const index = join(vault, "index.md");
  if (!metadata(vault) && command === "init") {
    try {
      mkdirSync(vault);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const info = metadata(vault);
  if (!info) throw new Error("Vault not enabled. Run init first.");
  if (!info.isDirectory()) throw new Error("brain must be a directory within this worktree, not a symlink.");
  if (command === "init" || command === "sync") return update({ command, vault, index });
  const text = readIndex(index) ?? "";
  const range = managedRange(text);
  if (!range) throw new Error("Vault not enabled. Run init first.");
  const listing = renderIndex(vault);
  if (command === "list") return console.log(`${index}\n\n${listing}`);
  if (text.slice(...range) !== `${start}\n${listing}\n${end}`) throw new Error("brain/index.md is out of date. Run sync.");
}

