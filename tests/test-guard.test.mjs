// The shipped PreToolUse command that Claude Code and Droid run before each shell
// command. It refuses a full test run and stays silent for everything else.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "./scratch.mjs";

const pluginRoot = fileURLToPath(new URL("../plugins/pstack", import.meta.url));
const groups = JSON.parse(readFileSync(join(pluginRoot, "hooks/hooks.json"), "utf8")).hooks.PreToolUse;
const hook = groups?.[0].hooks[0];
const MARKER = "# full-suite: user asked";
const silent = { status: 0, out: "", err: "" };

function run(input, { home = scratch("test-guard-home-"), cwd = scratch("test-guard-work-"), env = {} } = {}) {
  const r = spawnSync("sh", ["-c", hook.command], {
    input,
    cwd,
    env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, ...env },
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const payload = (command, tool_name = "Bash") => JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", tool_name, tool_input: { command } });

function verdict(command, options) {
  const r = run(payload(command), options);
  expect({ command, status: r.status, err: r.err }).toEqual({ command, status: 0, err: "" });
  if (r.out === "") return "runs";
  const { hookEventName, permissionDecision } = JSON.parse(r.out).hookSpecificOutput;
  expect({ hookEventName, permissionDecision }).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny" });
  return "refused";
}

const settings = (dir, text) => {
  mkdirSync(join(dir, ".agents"), { recursive: true });
  writeFileSync(join(dir, ".agents/test-guard"), text);
  return dir;
};

describe("the hook entry", () => {
  test("runs before shell commands only", () => {
    expect(groups).toHaveLength(1);
    expect(groups[0].matcher).toBe("Bash");
  });

  // Claude Code on Windows without Git Bash blocks the call when a PreToolUse
  // hook fails and onFailure is unset, which would stop every shell command.
  test("lets the command run when the hook itself cannot", () => {
    expect(hook.onFailure).toBe("continue");
  });
});

describe("a full test run is refused", () => {
  test.each([
    "npm test",
    "npm t",
    "npm run test",
    "npm run test:all",
    "npm --silent test",
    "pnpm test",
    "pnpm -r test",
    "yarn test",
    "yarn run test",
    "bun test",
    "bun run test",
    "npm test -- --reporter verbose --maxWorkers 4",
    "npx jest",
    "npx --yes vitest run",
    "pnpm exec vitest run --coverage",
    "pnpm vitest run",
    "./node_modules/.bin/jest --config jest.config.js",
    "npx playwright test",
    "node --test",
    "turbo run lint test",
    "pytest",
    "pytest -q -n 4 --tb short",
    "python -m pytest -x",
    "python3.12 -m unittest discover -s tests",
    "uv run pytest",
    "poetry run pytest -n auto",
    "python manage.py test",
    "cargo test",
    "cargo test --workspace --jobs 4",
    "cargo nextest run",
    "go test ./...",
    "go test -race -count 1 ./...",
    "bundle exec rspec",
    "bin/rails test",
    "vendor/bin/phpunit",
    "php artisan test",
    "mvn clean test",
    "./gradlew test",
    "dotnet test",
    "make test",
    "make -j8 test",
    "npm test -- --watchAll=false",
    "npx jest --ci --maxWorkers 50%",
    "node --test --test-reporter tap",
    "node --import tsx --test",
    "pytest -xvs -ra -n4 --maxfail=1",
    "pytest -W ignore --junit-xml reports/tests.xml",
    "pytest -vrA tests/login.py; pytest -v",
    "pytest -qra --capture=no --color yes",
    "python manage.py test -v 2",
    "cargo test --color always -j 4",
    "bun test --dots --update-snapshots",
    "node --test -r ts-node/register",
    "npx jest --watchAll",
    "npx vitest --bail 1",
    "npx vitest run --update all --silent passed-only",
    "npx jest --watch=false",
    "npx playwright test --update-snapshots all",
    "npx playwright test --config playwright.ci.config.ts",
    "python -m unittest discover --start-directory=tests --pattern='test_*.py' -t .",
    "make -j test",
    "make -j 8 --trace test",
    "./gradlew check -x lint",
    "./gradlew test -x check",
    "bash --norc -c 'npm test'",
    "cargo test --all-features -- --nocapture",
    "go test ./... -coverprofile cover.out",
    "deno test --allow-read",
    "mvn -B -ntp clean verify",
    "./gradlew build test -x lint --no-daemon",
  ])("%s", (command) => {
    expect(verdict(command)).toBe("refused");
  });

  test.each([
    ["the whole test folder", "pytest tests/"],
    ["the current folder", "pytest ."],
    ["a glob over the whole test folder", "bun test ./tests/*.test.mjs"],
    ["a quoted glob over everything", "npx jest '**/*.test.ts'"],
    ["a filter on its output that holds symbols", "node --test 2>&1 | grep -E '^✖|^ℹ (pass|fail)'"],
    ["the pattern every test file has", "python3 -m unittest discover -s tests -p 'test_*.py' -v"],
    ["the suffix every test file has", "pytest tests/*_test.py"],
  ])("naming %s", (_, command) => {
    expect(verdict(command)).toBe("refused");
  });

  test.each([
    ["after a cd", "cd packages/api && npm test"],
    ["with output cut short", "npm test 2>&1 | tail -50"],
    ["with output saved", "pytest > out.txt 2>&1"],
    ["with variables set", "CI=1 NODE_ENV=test npm test"],
    ["through env, timeout and time", "time env CI=1 timeout -k 5 600 npm test"],
    ["through time -p", "time -p npm test"],
    ["through sudo", "sudo -n -u app npm test"],
    ["through command -p", "command -p pytest"],
    ["through uv with its own options", "uv run -p 3.12 --with rich pytest"],
    ["through wrappers with attached values", "sudo --user=app timeout --signal=KILL 600 uv run --python=3.12 pytest"],
    ["through prove.sh", "bash /plugin/skills/show-me-your-work/scripts/prove.sh log.tsv auth 'reset works' 'users asked' -- npm test"],
    ["in a subshell", "(cd api; pytest)"],
    ["in a condition", "if npm test; then echo ok; fi"],
    ["inside a quoted substitution", 'result="$(npm test 2>&1)"'],
    ["on a later line", "git status\nnpm test\n"],
    ["over a line continuation", "npm \\\n  test"],
    ["after a heredoc", "cat > note.txt <<'EOF'\nhello\nEOF\nnpm test"],
    ["after a focused run", "pytest tests/test_a.py && pytest"],
  ])("%s", (_, command) => {
    expect(verdict(command)).toBe("refused");
  });
});

describe("a focused run goes through", () => {
  test.each([
    "bash /plugin/skills/show-me-your-work/scripts/prove.sh log.tsv auth 'npm test' 'pytest' -- npm test -- tests/login.test.js",
    "npm test -- tests/login.test.js",
    "npm test -- -t 'logs in'",
    "npm test --workspace=api",
    "pnpm --filter api test",
    "bun test tests/login.test.mjs",
    "bun test --test-name-pattern login",
    "npx jest --findRelatedTests src/login.ts",
    "npx vitest run src/login.test.ts",
    "npx vitest run --changed",
    "npx playwright test --grep login",
    "node --test tests/login.test.js",
    "turbo run test --filter=api",
    "pytest tests/test_login.py",
    "pytest tests/test_login.py::test_ok",
    "pytest tests/*login*",
    "pytest -k login",
    "pytest -m 'not slow'",
    "pytest --lf",
    "python -m unittest tests.test_login",
    "python3 -m unittest discover -s tests -p test_login.py -v",
    "python manage.py test accounts",
    "cargo test login",
    "cargo test -p api",
    "cargo test --test login",
    "go test ./login",
    "go test ./login/...",
    "go test ./... -run TestLogin",
    "bundle exec rspec spec/login_spec.rb",
    "bin/rails test test/models/user_test.rb",
    "vendor/bin/phpunit --filter Login",
    "mvn test -Dtest=LoginTest",
    "mvn -pl api test",
    "./gradlew test --tests LoginTest",
    "./gradlew :api:test",
    "dotnet test --filter Login",
    "make test TESTS=tests/login.py",
    "pytest -k=login",
    "pytest -klogin",
    "pytest -m=unit",
    "npx vitest run --project api",
    "npx jest --changedSince=main",
    "npx playwright test --shard=1/4",
    "node --test --test-only",
    "python -m unittest -c tests.test_login",
    "npm test -- --an-option-the-guard-has-never-seen",
    "pytest --trace tests/test_login.py::test_login",
    "cargo test 404",
    "cargo test spec",
    "cargo test src",
    "npx jest 404",
    "npx jest --bail 404",
    "bun test --bail 404",
    "npx jest --watch",
    "npm --prefix packages/api test",
    "pnpm --dir packages/api test",
    "make -C packages/api test",
    "cargo test --manifest-path crates/api/Cargo.toml",
    "uv run --package api pytest",
    "uv run --package=api pytest",
    "uv run --directory=packages/api pytest",
    "uv run --directory=packages/pytest pytest",
    "uv run --config tests/login pytest",
    "pytest --cov= tests/test_login.py",
    "npm exec --workspace=api -- vitest run",
    "npm test -- --package api",
    "npx vitest run -u src/login.test.ts",
    "npx playwright test --config tests/login",
    "npx playwright test --config=tests/login",
    "python -m unittest discover --pattern=test_login.py",
    "python -m unittest discover -s tests -ptest_login.py",
    "python -m unittest discover --start-directory=tests/unit",
  ])("%s", (command) => {
    expect(verdict(command)).toBe("runs");
  });
});

describe("anything that is not a test run goes through", () => {
  test.each([
    "ls -la",
    "npm run build",
    "npm run test:unit",
    "npm install",
    "make",
    "cargo build",
    "go vet ./...",
    "pytest --version",
    "pytest --collect-only",
    "pytest --markers",
    "pytest --fixtures",
    "cargo test --no-run",
    "make -n test",
    "make -q test",
    "npx jest -v",
    "npx vitest -v",
    "mvn -v test",
    "gradle build -x test",
    "./gradlew check -x test",
    "./gradlew test --exclude-task :api:test",
    "mvn verify -Dmaven.test.skip=true",
    "command -v pytest",
    "command -pv pytest",
    "command -p -v pytest",
    "bash -n -c 'npm test'",
    "bash -nc 'npm test'",
    "command -v jest >/dev/null 2>&1 || npm install",
    "echo npm test",
    "grep -rn 'npm test' docs",
    'git commit -m "Say when npm test runs"',
    "git log --grep test",
    "./check-all.sh",
    "# npm test",
    "cat > ci.sh <<'EOF'\nnpm test\nEOF",
    "cat <<-EOF > ci.sh\n\tnpm test\n\tEOF\nls",
    "git commit -m \"$(cat <<'EOF'\nQuote a \"word\nnpm test\nEOF\n)\"",
    "",
  ])("%j", (command) => {
    expect(verdict(command)).toBe("runs");
  });
});

describe("the marker for a run the user asked for", () => {
  test("lets the full run through", () => {
    expect(verdict(`npm test ${MARKER}`)).toBe("runs");
    expect(verdict(`cd api && pytest 2>&1 | tail -5 ${MARKER}`)).toBe("runs");
  });

  test("counts only as a real comment", () => {
    expect(verdict(`echo '${MARKER}' && npm test`)).toBe("refused");
  });

  test("covers the runs before it, and no later one", () => {
    expect(verdict(`npm test; pytest ${MARKER}`)).toBe("runs");
    expect(verdict(`cd api\nnpm test ${MARKER}\necho done`)).toBe("runs");
    expect(verdict(`npm test ${MARKER}\npytest`)).toBe("refused");
    expect(verdict(`${MARKER}\nnpm test`)).toBe("refused");
  });

  test("needs its exact words, and may end a sentence", () => {
    expect(verdict(`npm test ${MARKER}-not`)).toBe("refused");
    expect(verdict(`npm test ${MARKER} not to run it`)).toBe("refused");
    expect(verdict("npm test # the full suite, please")).toBe("refused");
    expect(verdict(`npm test ${MARKER}.`)).toBe("runs");
  });

  test("is named in the refusal, with the focused run first", () => {
    const { permissionDecisionReason: reason } = JSON.parse(run(payload("npm test")).out).hookSpecificOutput;
    expect(reason).toContain(MARKER);
    expect(reason).toMatch(/test files/);
    expect(reason.indexOf("test files")).toBeLessThan(reason.indexOf(MARKER));
  });
});

describe("the settings file", () => {
  test.each(["off\n", "# our choice\n  off  \r\n"])("%j in the home folder turns the guard off", (text) => {
    expect(verdict("npm test", { home: settings(scratch("test-guard-home-"), text) })).toBe("runs");
  });

  test("off in the repository turns the guard off from any folder in it", () => {
    const repo = settings(scratch("test-guard-repo-"), "off\n");
    spawnSync("git", ["init", "-q", repo]);
    mkdirSync(join(repo, "api"));
    expect(verdict("npm test", { cwd: join(repo, "api") })).toBe("runs");
  });

  test("names more full runs, from both files", () => {
    const home = settings(scratch("test-guard-home-"), "# everywhere\nmake ci\n");
    const cwd = settings(scratch("test-guard-work-"), "./check-all.sh\ntox -e py312\n");
    for (const command of ["make ci", "./check-all.sh", "bash -x; ./check-all.sh -v", "tox -e py312", "npm test"]) {
      expect(verdict(command, { home, cwd })).toBe("refused");
    }
    for (const command of ["make build", "./check-all.sh --fast", "./check-all.sh tests/login.sh", "tox -e lint", `make ci ${MARKER}`]) {
      expect(verdict(command, { home, cwd })).toBe("runs");
    }
  });

  test("a named command counts with its folder and its options", () => {
    const cwd = settings(scratch("test-guard-work-"), "./scripts/check.sh --all-tests\n");
    for (const command of ["./scripts/check.sh --all-tests", "sh scripts/check.sh --all-tests --verbose"]) {
      expect(verdict(command, { cwd })).toBe("refused");
    }
    for (const command of ["./scripts/check.sh", "./scripts/check.sh --lint", "./other/check.sh --all-tests"]) {
      expect(verdict(command, { cwd })).toBe("runs");
    }
  });

  test("a project's own prove.sh is a named command, not the decision log's helper", () => {
    const cwd = settings(scratch("test-guard-work-"), "./ci/prove.sh --all-tests\n./ci/prove.sh --suite all --env ci\n");
    for (const command of [
      "./ci/prove.sh --all-tests",
      "echo a b c d -- e f; ./ci/prove.sh --all-tests",
      "./ci/prove.sh --all-tests --ci --coverage --verbose -- tests/",
      "./ci/prove.sh --suite all --env ci -- --coverage",
    ]) {
      expect(verdict(command, { cwd })).toBe("refused");
    }
    for (const command of ["./ci/prove.sh --lint", "./ci/prove.sh --suite unit --env ci -- --coverage"]) {
      expect(verdict(command, { cwd })).toBe("runs");
    }
  });

  test("a named command counts with its options in any order, each with its own value", () => {
    const cwd = settings(scratch("test-guard-work-"), "./check.sh --suite all --env ci\nmake check\n");
    for (const command of ["./check.sh --env ci --suite all", "./check.sh --verbose --suite all --env ci", "make -j4 check"]) {
      expect(verdict(command, { cwd })).toBe("refused");
    }
    for (const command of ["./check.sh --env all --suite ci", "./check.sh --suite all", "./check.sh --suite all login --env ci", "make -n check"]) {
      expect(verdict(command, { cwd })).toBe("runs");
    }
  });

  test("a shorter named command does not hide a longer one", () => {
    const cwd = settings(scratch("test-guard-work-"), "./check.sh\n./check.sh --all-tests\n");
    expect(verdict("./check.sh", { cwd })).toBe("refused");
    expect(verdict("./check.sh --all-tests", { cwd })).toBe("refused");
    expect(verdict("./check.sh --lint", { cwd })).toBe("runs");
  });

  test("a line the guard cannot use leaves it on", () => {
    const cwd = settings(scratch("test-guard-work-"), `bash -c "make check"\n./check-all.sh\n`);
    expect(verdict("npm test", { cwd })).toBe("refused");
    expect(verdict("./check-all.sh", { cwd })).toBe("refused");
    expect(verdict("npm test -- login", { cwd })).toBe("runs");
  });

  test("a last line without a newline still counts", () => {
    expect(verdict("./check-all.sh", { cwd: settings(scratch("test-guard-work-"), "./check-all.sh") })).toBe("refused");
  });
});

describe("input the guard cannot judge", () => {
  test("Droid's own tool name gets the same verdict", () => {
    expect(JSON.parse(run(payload("npm test", "Execute")).out).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  test.each([
    ["no input", ""],
    ["broken JSON", '{"tool_input":{"command":"npm test"'],
    ["no command", JSON.stringify({ tool_name: "Bash", tool_input: {} })],
    ["a command that is not text", JSON.stringify({ tool_name: "Bash", tool_input: { command: ["npm", "test"] } })],
    ["an unclosed quote", payload("echo 'npm test")],
  ])("%s goes through", (_, input) => {
    expect(run(input)).toEqual(silent);
  });

  test("no HOME still refuses", () => {
    const r = spawnSync("sh", ["-c", hook.command], {
      input: payload("npm test"),
      cwd: scratch("test-guard-work-"),
      env: { PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: pluginRoot },
      encoding: "utf8",
    });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain('"deny"');
  });

  // MiniMax Code reads the same hooks file, and nobody has tried a refusal there.
  test("MiniMax Code gets no verdict", () => {
    expect(run(payload("npm test"), { env: { MINIMAX_PLUGIN_ROOT: pluginRoot } })).toEqual(silent);
  });

  test("a large file written through a heredoc goes through quickly", () => {
    const body = "const line = \"some 'quoted' text\"; // npm test\n".repeat(4000);
    const started = performance.now();
    expect(verdict(`cat > big.js <<'EOF'\n${body}EOF`)).toBe("runs");
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
