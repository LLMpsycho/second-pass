import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CREDIT, OURS, rewrite, staleFiles } from "../tools/identity.mjs";
import { scratch } from "./scratch.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ours = `${OURS.owner}/${OURS.repo}`;

describe("repository identity", () => {
  test("no file sends an install, report or reader to the original port", () => {
    expect(staleFiles(root).map(({ path }) => path)).toEqual([]);
  });

  test("addresses, install names and checkout folders move to this repository", () => {
    const before = [
      "https://github.com/michael-denyer/pstack-claude/issues",
      "https://github.com/michael-denyer/pstack-claude/security/advisories/new",
      "/plugin install pstack@pstack-claude",
      "cd pstack-claude",
      "npx open-pstack --only droid",
      "Run `open-pstack --only droid`",
      "Usage: open-pstack [options]",
      "node installer/bin/open-pstack.mjs --only droid",
    ].join("\n");
    expect(rewrite("README.md", before).split("\n")).toEqual([
      `https://github.com/${ours}/issues`,
      `https://github.com/${ours}/security/advisories/new`,
      `/plugin install pstack@${OURS.repo}`,
      `cd ${OURS.repo}`,
      `npx github:${ours} --only droid`,
      `Run \`npx github:${ours} --only droid\``,
      `Usage: npx github:${ours} [options]`,
      "node installer/bin/open-pstack.mjs --only droid",
    ]);
  });

  test("a rewrite leaves files Git does not track alone", () => {
    const repo = scratch("identity-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    for (const name of ["tracked.md", "notes.md"]) writeFileSync(join(repo, name), "npx open-pstack\n");
    execFileSync("git", ["add", "tracked.md"], { cwd: repo });
    expect(staleFiles(repo).map(({ path }) => path)).toEqual(["tracked.md"]);
  });

  test("another owner's copy keeps its address", () => {
    const fork = "https://github.com/someone/pstack-claude/issues/7";
    expect(rewrite("README.md", fork)).toBe(fork);
  });

  test("npx finds the installer from the repository root", () => {
    const { bin } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(Object.keys(bin)).toEqual([OURS.repo]);
    const listed = spawnSync("node", [join(root, bin[OURS.repo]), "--list"], { encoding: "utf8" });
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain("Claude Code");
  });

  test("links to the original's numbered issues, pull requests and commits stay", () => {
    const links = ["issues/22", "pull/717", "commit/7a08148e"].map(
      (tail) => `https://github.com/michael-denyer/pstack-claude/${tail}`,
    );
    for (const link of links) expect(rewrite("CONTRIBUTING.md", link)).toBe(link);
  });

  test("credits, release history and the author's other projects stay", () => {
    const credit = "The pstack-claude port is (c) 2026 Michael Denyer, michael-denyer/pstack-claude";
    for (const path of ["LICENSE", "NOTICE.md", "NOTICE-skills.md", "plugins/pstack/LICENSE", "CHANGES.md"]) {
      expect(rewrite(path, credit)).toBe(credit);
    }
    const other = "https://github.com/michael-denyer/agent-formal-verify by Michael Denyer";
    expect(rewrite("README.md", other)).toBe(other);
    const link = "[pstack-claude](https://github.com/michael-denyer/pstack-claude)";
    expect(rewrite("README.md", `Built on ${link}. cd pstack-claude`)).toBe(`Built on ${link}. cd ${OURS.repo}`);
  });

  test("an instruction to uninstall the original keeps its name", () => {
    for (const line of ["droid plugin uninstall pstack@pstack-claude", "Uninstall `pstack@pstack-claude` first"]) {
      expect(rewrite("README.md", line)).toBe(line);
    }
    expect(rewrite("README.md", "claude plugin update pstack@pstack-claude")).toBe(`claude plugin update pstack@${OURS.repo}`);
  });

  // Both repositories raise their own version, so every merge conflicts on it.
  test("a merge conflict on a version line alone keeps this repository's version", () => {
    const conflict = (ours, theirs, base = "") => `<<<<<<< HEAD\n${ours}\n${base}=======\n${theirs}\n>>>>>>> v1.0.4\n`;
    expect(rewrite("VERSION", conflict("2.0.0", "1.0.4"))).toBe("2.0.0\n");
    const line = (version) => `  "version": "${version}",`;
    const base = `||||||| 7a08148\n${line("1.0.3")}\n`;
    for (const text of [conflict(line("2.0.0"), line("1.0.4")), conflict(line("2.0.0"), line("1.0.4"), base)]) {
      expect(rewrite("package.json", `{\n${text}  "private": true\n}\n`)).toBe(`{\n${line("2.0.0")}\n  "private": true\n}\n`);
    }
    const real = conflict(`${line("2.0.0")}\n  "type": "module",`, line("1.0.4"));
    expect(rewrite("package.json", real)).toBe(real);
  });

  test("the README credits the port this repository is built on", () => {
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain(CREDIT);
  });

  test("a second run changes nothing", () => {
    const manifest = JSON.stringify({
      author: { name: "Michael Denyer", url: "https://github.com/michael-denyer" },
      developerName: "Michael Denyer (port of Lauren Tan's pstack)",
      repository: "https://github.com/michael-denyer/pstack-claude",
    });
    const once = rewrite("package.json", manifest);
    expect(JSON.parse(once).author).toEqual({ name: OURS.name, url: `https://github.com/${OURS.owner}` });
    expect(JSON.parse(once).repository).toBe(`https://github.com/${ours}`);
    expect(rewrite("package.json", once)).toBe(once);
  });
});
