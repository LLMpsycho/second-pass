// Points addresses at this repository instead of the port it is built on, so a
// merge from upstream cannot send installs, reports or readers to the wrong
// project. It also settles that merge's version conflicts. Safe to rerun.
//
//   bun tools/identity.mjs           rewrite the tree
//   bun tools/identity.mjs --check   list files that still need it, exit 1 if any
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UPSTREAM = { owner: "michael-denyer", name: "Michael Denyer", repo: "pstack-claude" };
export const OURS = { owner: "LLMpsycho", name: "LLMpsycho", repo: "second-pass" };

// A link labelled with the original's own name is a credit, wherever it appears.
export const CREDIT = `[${UPSTREAM.repo}](https://github.com/${UPSTREAM.owner}/${UPSTREAM.repo})`;

// These name the original on purpose: credits, release history and recorded data.
const KEEP = [
  /(^|\/)(LICENSE|NOTICE)[^/]*$/,
  /^CHANGES\.md$/,
  /(^|\/)(assets|fixtures)\//,
  /\/watch-pr\/head-checks\.port\.test\.ts$/,
  /^tests\/directory-scan\.test\.mjs$/,
  /^\.github\/workflows\/upstream-release\.yml$/,
  /^(tools|tests)\/identity(\.test)?\.mjs$/,
];

const MANIFEST = /(^|\/)(package|plugin|marketplace|kimi\.plugin)\.json$/;

export const isKept = (path) => KEEP.some((pattern) => pattern.test(path));

function rewriteAddresses(path, text) {
  // A numbered issue, pull request or commit exists only in the original.
  let out = text.replace(
    /michael-denyer\/pstack-claude(?!\/(?:issues|pull|commit)\/[0-9a-f])/g,
    `${OURS.owner}/${OURS.repo}`,
  );
  // Another owner's copy keeps its address.
  out = out.replace(/(?<!github\.com[/:][\w.-]+\/|michael-denyer\/)\bpstack-claude\b/g, OURS.repo);
  // The npm package of that name installs the original, so run this repository's copy.
  out = out.replace(/\bnpx open-pstack\b|(?<![\w./-])open-pstack(?= (?:--|\[))/g, `npx github:${OURS.owner}/${OURS.repo}`);
  if (path === ".github/CODEOWNERS") out = out.replaceAll(`@${UPSTREAM.owner}`, `@${OURS.owner}`);
  if (MANIFEST.test(path)) {
    out = out
      .replaceAll(`"https://github.com/${UPSTREAM.owner}"`, `"https://github.com/${OURS.owner}"`)
      .replaceAll(`"${UPSTREAM.name}"`, `"${OURS.name}"`)
      .replaceAll(
        `"${UPSTREAM.name} (port of Lauren Tan's pstack)"`,
        `"${OURS.name} (built on ${UPSTREAM.name}'s port of Lauren Tan's pstack)"`,
      );
  }
  return out;
}

// The original's install name also stays where a reader is told to uninstall it.
const KEPT_TEXT = /(\[pstack-claude\]\(https:\/\/github\.com\/michael-denyer\/pstack-claude\)|uninstall `?pstack@pstack-claude\b)/i;

// Both repositories raise their own version, so every merge conflicts on each
// line that holds it. This repository's side is the first.
const VERSION_LINE = String.raw`[ \t]*(?:"version": ")?\d+\.\d+\.\d+(?:",?)?\n`;
const VERSION_CONFLICT = new RegExp(`^<{7} .*\\n(${VERSION_LINE})(?:\\|{7}.*\\n${VERSION_LINE})?={7}\\n${VERSION_LINE}>{7} .*\\n`, "gm");

export function rewrite(path, text) {
  if (isKept(path)) return text;
  return text
    .replace(VERSION_CONFLICT, "$1")
    .split(KEPT_TEXT)
    .map((part, i) => (i % 2 ? part : rewriteAddresses(path, part)))
    .join("");
}

// Tracked files only, which include a merge's additions. An untracked file may
// be the maintainer's own notes.
export function staleFiles(root) {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(listed.split("\0").filter(Boolean))].flatMap((path) => {
    const at = join(root, path);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat?.isFile()) return [];
    const text = readFileSync(at, "utf8");
    if (text.includes("\0")) return [];
    const next = rewrite(path, text);
    return next === text ? [] : [{ path, at, next }];
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--check")) {
    console.error("usage: bun tools/identity.mjs [--check]");
    process.exit(2);
  }
  const stale = staleFiles(join(dirname(fileURLToPath(import.meta.url)), ".."));
  if (args.includes("--check")) {
    for (const { path } of stale) console.error(`${path} still points at ${UPSTREAM.owner}/${UPSTREAM.repo}`);
    if (stale.length) process.exit(1);
    console.log(`ok: every address points at ${OURS.owner}/${OURS.repo}`);
  } else {
    for (const { path, at, next } of stale) {
      writeFileSync(at, next);
      console.log(`rewrote ${path}`);
    }
  }
}
