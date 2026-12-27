import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { scratch } from "./scratch.mjs";

const workflow = Bun.YAML.parse(
  readFileSync(new URL("../.github/workflows/upstream-release.yml", import.meta.url), "utf8"),
);
const step = workflow.jobs.notify.steps.find(({ name }) => name === "Open or update the issue");

const identity = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function git(cwd, ...args) {
  const { status, stderr } = spawnSync("git", args, { cwd, env: { ...process.env, ...identity }, encoding: "utf8" });
  if (status !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
}

// Two real repositories: an upstream with the given release tags, and a clone
// taken at `merged`. The gh on the path is a stub that records its arguments
// and answers `issue list` with `openIssue`, if asked for the author GitHub
// gives the job's own issues. gh's `app/github-actions` form finds none.
function runStep({ releases, merged, openIssue = "", ghFails = false }) {
  const dir = scratch("pstack-upstream-step-");
  const upstream = join(dir, "upstream");
  const ours = join(dir, "ours");
  mkdirSync(upstream);
  mkdirSync(join(dir, "bin"));
  git(upstream, "init", "-q", "-b", "main");
  git(upstream, "commit", "-q", "--allow-empty", "-m", "start");
  if (!merged) git(dir, "clone", "-q", "--no-tags", upstream, ours);
  for (const tag of releases) {
    git(upstream, "commit", "-q", "--allow-empty", "-m", tag);
    git(upstream, "tag", tag);
    if (tag === merged) git(dir, "clone", "-q", "--no-tags", upstream, ours);
  }
  const calls = join(dir, "calls");
  writeFileSync(calls, "");
  writeFileSync(join(dir, "step.sh"), step.run);
  writeFileSync(
    join(dir, "bin/gh"),
    '#!/bin/bash\n[ -z "$GH_FAILS" ] || exit 1\nif [ "$2" = list ]; then case "$*" in *"--author github-actions[bot] "*) echo "$OPEN_ISSUE" ;; esac; else echo "$*" >> "$CALLS"; fi\n',
    { mode: 0o755 },
  );
  const { status, stdout, stderr } = spawnSync("bash", ["-e", join(dir, "step.sh")], {
    cwd: ours,
    env: {
      ...identity,
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      RUNNER_TEMP: dir,
      UPSTREAM: upstream,
      CALLS: calls,
      OPEN_ISSUE: openIssue,
      GH_FAILS: ghFails ? "1" : "",
    },
    encoding: "utf8",
  });
  const body = join(dir, "upstream-release.md");
  return {
    status,
    stdout,
    stderr,
    calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
    body: existsSync(body) ? readFileSync(body, "utf8") : null,
  };
}

describe.skipIf(process.platform === "win32")("the upstream release notice", () => {
  test("stays silent when the newest release is merged", () => {
    const run = runStep({ releases: ["v1.0.3"], merged: "v1.0.3" });
    expect(run).toMatchObject({ status: 0, stdout: "v1.0.3 is already merged\n", calls: [] });
  });

  test("opens one issue for the newest release, by version and not by text order", () => {
    const run = runStep({ releases: ["v1.0.3", "v1.0.9", "v1.0.10"], merged: "v1.0.3" });
    expect(run.status).toBe(0);
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toStartWith("issue create --title Merge pstack v1.0.10 ");
    expect(run.body).toContain("\ngit merge v1.0.10\nbun tools/identity.mjs\n");
  });

  test("updates the open issue instead of adding another", () => {
    const run = runStep({ releases: ["v1.0.3", "v1.0.4"], merged: "v1.0.3", openIssue: "7" });
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toStartWith("issue edit 7 --title Merge pstack v1.0.4 ");
  });

  test("ignores tags that are not releases", () => {
    const run = runStep({ releases: ["v1.0.3", "v2.0.0-rc.1", "nightly"], merged: "v1.0.3" });
    expect(run).toMatchObject({ status: 0, calls: [] });
  });

  test("fails when upstream has no releases or GitHub refuses the issue", () => {
    expect(runStep({ releases: [] })).toMatchObject({ status: 1, calls: [] });
    expect(runStep({ releases: ["v1.0.4"], ghFails: true }).status).toBe(1);
  });

  test("can write issues and nothing else", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.notify.permissions).toEqual({ contents: "read", issues: "write" });
  });
});
