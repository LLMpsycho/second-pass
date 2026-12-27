# Refuses a shell command that runs a project's whole test suite. Run after
# json.awk, with the PreToolUse payload on stdin. Prints one deny decision, or
# nothing, which leaves the call to the normal permission flow. A command it
# cannot read passes, and so does one with a program or a flag it does not know.
BEGIN {
  if (!jparse() || JT["/tool_input/command"] != "string") exit 0
  S = jget("/tool_input/command")
  if (JBAD) exit 0
  tables()
  settings(ENVIRON["HOME"] "/.agents/test-guard")
  settings(ENVIRON["PSTACK_REPO"] "/.agents/test-guard")
  if (OFF) exit 0
  # Reading a settings line can set these.
  FULL = BAD = HEREDOCS = 0
  at = 1
  len = length(S)
  scan("")
  if (FULL && !BAD) refuse()
  exit 0
}

function refuse() {
  print "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"" \
    "Full test run refused. Run only the tests for what you changed: name the test files, or a test name filter, in the command. " \
    "If this project cannot run part of its tests, leave the full run to the user or CI and say so in your reply. " \
    "Only if the user asked for the full suite, run the same command with `# full-suite: user asked` at its end.\"}}"
}

function set(A, words, value,    n, i, L) {
  n = split(words, L, " ")
  for (i = 1; i <= n; i++) A[L[i]] = value
}

# RUNNER holds the words that start a whole suite. In a GOALS tool, a test goal
# counts wherever it stands among the goals.
function tables(    n, i, L) {
  MODE = "^([0-9]+|all|new|none|changed|missing|default|passed-only)$"
  n = split("npm test|npm t|npm run test|npm run test:all|pnpm test|pnpm t|pnpm run test|pnpm run test:all|" \
    "yarn test|yarn run test|yarn test:all|yarn run test:all|bun test|bun run test|bun run test:all|deno test|" \
    "jest|vitest|vitest run|playwright test|node --test|" \
    "pytest|unittest|unittest discover|manage.py test|" \
    "cargo test|cargo t|cargo nextest run|go test|rspec|rails test|phpunit|pest|php artisan test|dotnet test", L, "|")
  for (i = 1; i <= n; i++) RUNNER[L[i]] = 1
  GOALS["make"] = GOALS["just"] = GOALS["turbo"] = " test "
  GOALS["rake"] = " test spec "
  GOALS["mvn"] = " test verify "
  GOALS["gradle"] = " test check "

  # Flags that leave a full run full: 1 stands alone, 2 takes a value, 3 may take
  # a number or a mode, 4 takes a value that names tests. Any other flag may pick
  # tests, name one package or run none.
  # `tool:-x` is that tool's own meaning, for a flag that differs between tools.
  set(FLAG, "-q -s -v -x --verbose --quiet --silent --ci --run --watchAll --bail --fail-fast --failfast --no-fail-fast --exitfirst " \
    "--coverage --no-coverage --no-cov --cache --no-cache --cache-clear -u --update --updateSnapshot --update-snapshots " \
    "--color --colors --no-color --no-header --no-summary --disable-warnings --strict-markers --showlocals --dots " \
    "-i --runInBand --detectOpenHandles --forceExit --passWithNoTests --pass-with-no-tests --headed " \
    "--if-present --workspaces --recursive --parallel --stream --force " \
    "--all-features --all-targets --no-default-features --release --locked --offline --frozen --nocapture --no-capture " \
    "-race -cover -failfast -json --testdox --stop-on-failure --no-build --no-restore --nologo " \
    "--info --stacktrace --no-daemon --rerun-tasks --continue --build-cache --batch-mode --no-transfer-progress " \
    "--allow-all --allow-read --allow-write --allow-net --allow-env --allow-run --allow-sys --allow-ffi " \
    "--experimental-test-coverage --experimental-strip-types --experimental-vm-modules --test-force-exit " \
    "--enable-source-maps --no-warnings pytest:-l pytest:--disable-pytest-warnings " \
    "unittest:-b unittest:--buffer unittest:-c unittest:--catch unittest:-f jest:-b " \
    "vitest:-w vitest:--watch bun:--watch node:--watch npm:-ws pnpm:-r pnpm:-w cargo:--workspace cargo:--all cargo:-r " \
    "make:-k make:--keep-going make:-B make:--always-make make:--ignore-errors make:--trace rake:-t rake:--trace " \
    "gradle:--profile deno:-A mvn:-B mvn:-U mvn:-e mvn:-o mvn:-X mvn:-ntp", 1)
  set(FLAG, "--config --configuration --rootdir --settings " \
    "--reporter --reporters --outputFile --format --logger --log-level --log-cli-level --log-file --environment --env --pool --browser " \
    "--tb --cov --cov-report --junitxml --junit-xml --dist --numprocesses --durations --maxfail --max-failures --import-mode " \
    "--maxWorkers --max-workers --minWorkers --workers --retries --retry --repeat-each --output --order --seed " \
    "--timeout --testTimeout --hookTimeout --test-timeout --test-threads --concurrency " \
    "--coverageDirectory --coverageReporters --coverageProvider --coverage-reporter --coverage-dir " \
    "--test-reporter --test-reporter-destination --test-concurrency --test-isolation --experimental-test-isolation " \
    "--import --loader --experimental-loader --require --conditions " \
    "--features --target --verbosity --collect --results-directory --exclude-task " \
    "-count -timeout -parallel -tags -coverprofile -covermode -coverpkg " \
    "pytest:-c pytest:--config-file pytest:-n pytest:-o pytest:--override-ini pytest:-p pytest:-r pytest:--report-chars " \
    "pytest:-W pytest:--pythonwarnings pytest:--capture pytest:--color manage.py:-v " \
    "jest:-c jest:-w jest:--testEnvironment vitest:-c playwright:-j playwright:--trace " \
    "unittest:-t unittest:--top-level-directory " \
    "rspec:-f rspec:-r rake:-r phpunit:-c cargo:-F cargo:--color cargo:--profile node:-r node:-C go:-p " \
    "dotnet:-c dotnet:-e dotnet:-f dotnet:--framework dotnet:-l dotnet:-o dotnet:-r dotnet:-s dotnet:-v " \
    "make:-f make:--file make:--makefile mvn:-T gradle:-x " \
    "env:-u env:--unset nice:-n nice:--adjustment sudo:-u sudo:--user sudo:-g sudo:--group " \
    "timeout:-k timeout:--kill-after timeout:-s timeout:--signal time:-f time:-o exec:-a npx:-p npx:--package " \
    "uv:-p uv:--python uv:-w uv:--with uv:--extra uv:--group uv:--env-file " \
    "coverage:--source coverage:--rcfile coverage:--omit coverage:--include coverage:--data-file", 2)
  set(FLAG, "-j --jobs rspec:--profile vitest:--bail vitest:--silent vitest:-u vitest:--update " \
    "playwright:-u playwright:--update-snapshots", 3)
  set(FLAG, "unittest:-p unittest:--pattern unittest:-s unittest:--start-directory playwright:-c playwright:--config", 4)
  # Quiet or verbose in most tools, but these print a version or run nothing.
  set(FLAG, "make:-q make:-v mvn:-v gradle:-v jest:-v vitest:-v rspec:-v node:-v npm:-v pnpm:-v yarn:-v bun:-v", 0)

  # Words that start another command.
  set(WRAPPER, "if then else elif do while until ! { time env nice nohup exec sudo stdbuf npx bunx pnpx corepack xvfb-run", 1)
  n = split("pnpm exec|pnpm dlx|yarn exec|yarn dlx|npm exec|bun x|uv run|poetry run|pipenv run|pdm run|hatch run|rye run|bundle exec|coverage run", L, "|")
  for (i = 1; i <= n; i++) WRAPPER[L[i]] = 1
}

# A settings file holds `off`, or one more full test command per line.
function settings(file,    line, n, i, j, L, name) {
  while ((getline line < file) > 0) {
    gsub(/^[ \t\r]+|[ \t\r]+$/, "", line)
    if (line == "off") OFF = 1
    else if (line != "" && line !~ /^#/) {
      n = split(line, L, /[ \t]+/)
      i = unwrap(L, n)
      if (i > n) continue
      name = here(L[i])
      for (j = i + 1; j <= n; j++) name = name " " L[j]
      OWN[++OWNS] = name
    }
  }
  close(file)
}

function here(path) {
  sub(/^\.\//, "", path)
  return path
}

# The name the tables know a program by.
function program(path) {
  if (path !~ /^-/) sub(/^.*\//, "", path)
  return path == "mvnw" ? "mvn" : path == "gradlew" ? "gradle" : path == "py.test" ? "pytest" : path
}

# The tool's own meaning of a flag, else the common one, else "".
function meaning(tool, flag) {
  if ((tool ":" flag) in FLAG) return FLAG[tool ":" flag]
  return flag in FLAG ? FLAG[flag] : ""
}

# A kind as in FLAG, or 0 for a flag that may change what runs. VALUE is the
# value attached to the flag, or "".
function flag_kind(tool, flag,    kind, i) {
  VALUE = ""
  if (flag == "--watch=false") return 1
  if ((i = index(flag, "=")) > 0) {
    VALUE = substr(flag, i + 1)
    flag = substr(flag, 1, i - 1)
  }
  kind = meaning(tool, flag)
  if (kind != "") return kind
  if (flag !~ /^-[A-Za-z]./) return 0
  # Short flags can be joined, with a value behind the last one: -xvs, -qra, -j8.
  for (i = 2; i <= length(flag); i++) {
    kind = meaning(tool, "-" substr(flag, i, 1))
    if (!kind) return 0
    if (kind > 1) {
      if (i < length(flag)) VALUE = substr(flag, i + 1)
      return kind
    }
  }
  return 1
}

# Skips a wrapper's own flags. Stops at one with a value it does not know, as in
# --package=api, because it may name one package. No runner has that name, so the
# command runs.
function past_flags(W, n, i, tool,    flag, attached) {
  for (; i <= n && W[i] ~ /^-/; i++) {
    flag = tool ":" W[i]
    attached = sub(/=.*/, "", flag)
    if (attached && !(flag in FLAG)) return i
    if (!attached && flag in FLAG && FLAG[flag] == 2) i++
  }
  return i
}

# Returns the index of the command that the words before it only start.
function unwrap(W, n,    i, j, w) {
  W[n + 1] = W[n + 2] = ""
  i = 1
  while (i <= n) {
    w = program(W[i])
    if (W[i] ~ /^[A-Za-z_][A-Za-z0-9_]*=/) i++
    else if (w == "command") {
      # -v and -V only look the program up.
      while (W[++i] ~ /^-/) if (W[i] ~ /^-[pvV]*[vV]/) return n + 1
    } else if (w in WRAPPER) i = past_flags(W, n, i + 1, w)
    else if ((w " " W[i + 1]) in WRAPPER) i = past_flags(W, n, i + 2, w)
    else if (w == "timeout") i = past_flags(W, n, i + 1, w) + 1
    else if (w ~ /^python[0-9.]*$/) {
      for (j = i + 1; W[j] ~ /^-/ && W[j] != "-m"; j++) ;
      if (W[j] != "-m" && program(W[j]) != "manage.py") return i
      i = W[j] == "-m" ? j + 1 : j
    } else if (w ~ /^(ba|z|da)?sh$/) {
      for (j = i + 1; W[j] ~ /^-/; j++) {
        # -n reads the commands and runs none.
        if (W[j] ~ /^-[a-z]*n[a-z]*$/) return n + 1
        if (W[j] ~ /^-[a-z]*c$/) { nested(W[j + 1]); return n + 1 }
      }
      i = j
    } else if (w ~ /^(pnpm|yarn|bun)$/ && W[i + 1] ~ /^(jest|vitest|playwright|turbo)$/) i++
    else return i
  }
  return i
}

# Puts the plain words after W[i] into P, behind the program in P[1], and
# returns the length of P. PICKS says whether a flag may change what runs.
function operands(W, n, i, P,    p, w, kind, tool) {
  PICKS = 0
  tool = P[1]
  p = 1
  while (++i <= n) {
    w = W[i]
    if (w !~ /^-/) P[++p] = w
    else if (tool == "node" && w == "--test") P[1] = "node --test"
    else if (w != "--") {
      kind = flag_kind(tool, w)
      if (VALUE == "" && w !~ /=/ && (kind == 2 && W[i + 1] !~ /^-/ || kind == 3 && W[i + 1] ~ MODE || kind == 4)) VALUE = W[++i]
      # Playwright takes a config file or a folder of tests here.
      if (kind == 4 && !(tool == "playwright" && VALUE ~ /\.[cm]?[jt]s$/)) P[++p] = VALUE
      if (!kind || (tool == "gradle" && w ~ /^(-x|--exclude-task)/ && VALUE ~ /^([^ ]*:)?test$/)) PICKS = 1
    }
  }
  return p
}

# Whether the words from P[i] leave a run full. A whole test folder, or a glob
# over it, names every test.
function names_all(P, i, p,    w) {
  for (; i <= p; i++) {
    w = here(P[i])
    sub(/^(tests?|specs?|__tests__|src)(\/|$)/, "", w)
    if (w !~ /^(\.|[*\/]*(test_?\*|\*_(test|spec))?(\.(test|spec))?(\.[A-Za-z]+)?)$/) return 0
  }
  return 1
}

# Whether the words from W[i] are the settings file's command `own`, and any
# other words leave it full. Options may stand in any order, but the words
# behind an option belong to it.
function is_own(own, W, n, i,    L, m, a, b, j, k, USED, REST, P) {
  m = split(own, L, " ")
  if (here(W[i]) != L[1]) return 0
  for (a = 2; a <= m; a = b) {
    b = a + 1
    if (L[a] ~ /^-/) while (b <= m && L[b] !~ /^-/) b++
    for (j = i + 1; j <= n; j++) {
      for (k = 0; a + k < b && !((j + k) in USED) && W[j + k] == L[a + k]; k++) ;
      if (a + k == b) break
    }
    if (j > n) return 0
    for (k = 0; a + k < b; k++) USED[j + k] = 1
  }
  k = 1
  for (j = i + 1; j <= n; j++) if (!(j in USED)) REST[++k] = W[j]
  REST[k + 1] = P[1] = ""
  return names_all(P, 2, operands(REST, k, 1, P)) && !PICKS
}

function full_run(W, n,    P, p, k, i, name, REST) {
  i = unwrap(W, n)
  if (i > n) return 0
  for (k = 1; k <= OWNS; k++) if (is_own(OWN[k], W, n, i)) return 1
  # prove.sh <logfile> <phase> <decision> <why> -- <command>. Judged after the
  # settings, because a project can have a prove.sh of its own.
  if (program(W[i]) == "prove.sh" && i + 5 < n && W[i + 5] == "--") {
    for (k = i + 6; k <= n; k++) REST[k - i - 5] = W[k]
    return full_run(REST, n - i - 5)
  }
  k = 0
  P[1] = program(W[i])
  p = operands(W, n, i, P)
  if (PICKS) return 0
  if (P[1] in GOALS) {
    for (i = 2; i <= p; i++) {
      if (P[i] ~ /=/) return 0
      if (index(GOALS[P[1]], " " P[i] " ")) k = 1
    }
    return k
  }
  # No entry in RUNNER is longer than three words.
  for (i = 1; i <= p && i <= 3; i++) {
    name = i == 1 ? P[1] : name " " P[i]
    if (name in RUNNER) k = i
  }
  if (!k) return 0
  # Any word after `cargo test` filters by test name.
  if (P[1] == "cargo") return k == p
  if (P[1] != "go") return names_all(P, k + 1, p)
  # `go test` alone covers one package.
  for (i = k + 1; i <= p; i++) if (P[i] ~ /^(\.\/)?\.\.\.$/) return 1
  return 0
}

# The reader below follows shell syntax only as far as it must to find where
# each command starts, so quoted text and heredoc bodies are never commands.

function judge(W, n) {
  if (n > 0 && !FULL && full_run(W, n)) FULL = 1
}

function nested(text,    s, a, l) {
  s = S; a = at; l = len
  S = text; at = 1; len = length(S)
  scan("")
  S = s; at = a; len = l
}

# Judges each command up to the closing character, or to the end for "".
function scan(closer,    W, n, c, w) {
  n = 0
  while (at <= len) {
    c = substr(S, at, 1)
    if (c == closer) { at++; break }
    if (c == " " || c == "\t" || c == "\r") at++
    else if (substr(S, at, 2) == "\\\n") at += 2
    else if (c == "#") {
      judge(W, n)
      n = 0
      comment()
    }
    else if (c == "<" || c == ">" || (c == "&" && substr(S, at + 1, 1) == ">")) redirect(closer)
    else if (index("\n;&|()", c)) {
      judge(W, n)
      n = 0
      at++
      if (c == "\n") skip_heredocs()
      else if (c == "(") scan(")")
    } else {
      w = word(closer)
      if (w !~ /^[0-9]+$/ || substr(S, at, 1) !~ /[<>]/) W[++n] = w
    }
  }
  judge(W, n)
}

# Position of the next ch from at, or 0. Looks ahead in pieces, because copying
# the rest of a long command for each search is slow.
function next_at(ch,    from, j) {
  for (from = at; from <= len; from += 512) if ((j = index(substr(S, from, 512), ch)) > 0) return from + j - 1
  return 0
}

function rest_of_line(    end, line) {
  end = next_at("\n")
  if (!end) end = len + 1
  line = substr(S, at, end - at)
  at = end
  return line
}

# The marker answers for the commands before it.
function comment() {
  if (rest_of_line() ~ /^#[ \t]*full-suite:[ \t]*user asked\.?[ \t\r]*$/) FULL = 0
}

function redirect(closer,    heredoc) {
  heredoc = substr(S, at, 2) == "<<" && substr(S, at + 2, 1) != "<"
  while (at <= len && index("<>&|", substr(S, at, 1))) at++
  if (heredoc && substr(S, at, 1) == "-") { at++; TABS[HEREDOCS + 1] = 1 }
  while (substr(S, at, 1) ~ /^[ \t]$/) at++
  if (heredoc) DELIMITER[++HEREDOCS] = word(closer)
  else word(closer)
}

function skip_heredocs(    i, line) {
  for (i = 1; i <= HEREDOCS; i++) {
    while (at <= len) {
      line = rest_of_line()
      at++
      if (i in TABS) sub(/^\t+/, "", line)
      if (line == DELIMITER[i]) break
    }
    delete TABS[i]
  }
  HEREDOCS = 0
}

function word(closer,    out, c, end) {
  out = ""
  while (at <= len) {
    c = substr(S, at, 1)
    if (c == closer || index(" \t\r\n;&|()<>", c)) break
    at++
    if (c == "\\") {
      c = substr(S, at++, 1)
      if (c != "\n") out = out c
    } else if (c == "'") {
      end = next_at("'")
      if (!end) { BAD = 1; end = len + 1 }
      out = out substr(S, at, end - at)
      at = end + 1
    } else if (c == "\"") out = out quoted()
    else out = out expanded(c)
  }
  return out
}

function quoted(    out, c) {
  out = ""
  while (at <= len) {
    c = substr(S, at++, 1)
    if (c == "\"") return out
    if (c == "\\") {
      c = substr(S, at++, 1)
      out = out (c == "\n" ? "" : index("$`\"\\", c) ? c : "\\" c)
    } else out = out expanded(c)
  }
  BAD = 1
  return out
}

# Judges a command substitution that starts at c, and stands for its output.
function expanded(c) {
  if (c == "`") { scan("`"); return "$" }
  if (c == "$" && substr(S, at, 1) == "(") { at++; scan(")") }
  return c
}
