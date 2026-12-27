#!/bin/sh
# Installs this checkout into a throwaway HOME with the real `droid` and checks
# what Droid made of it. The home has no sign-in, so `droid exec` stops before
# any model call, after the SessionStart hook has run.
set -eu
droid=${DROID:-$(command -v droid || true)}
[ -n "$droid" ] || { echo "skip: droid is not installed"; exit 0; }
repo=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM
mkdir "$tmp/home" "$tmp/work"
fail() { echo "FAIL: $1" >&2; exit 1; }
clean() { env -i PATH="$PATH" HOME="$tmp/home" TERM=dumb "$@"; }

clean "$droid" plugin marketplace add "$repo" >"$tmp/out" 2>&1 || { cat "$tmp/out"; fail "marketplace add"; }
clean "$droid" plugin install "pstack@$(basename "$repo")" --scope user >"$tmp/out" 2>&1 || { cat "$tmp/out"; fail "plugin install"; }
hook=$(find "$tmp/home/.factory/plugins/cache" -path '*/hooks/session-start.sh')
[ -f "$hook" ] || fail "no installed session-start.sh"
root=$(dirname "$(dirname "$hook")")

names() { (cd "$1" && find . -name "$2" | sort); }
[ "$(names "$root/skills" SKILL.md)" = "$(names "$repo/plugins/pstack/skills" SKILL.md)" ] || fail "installed skills differ"
[ "$(names "$root/droids" '*.md')" = "$(names "$repo/plugins/pstack/agents" '*.md')" ] || fail "agents did not become droids"
echo "ok: skills and droids installed"

# Record what the installed hook prints, then pass it through.
mv "$hook" "$hook.real"
cat >"$hook" <<EOF
#!/bin/sh
sh "$hook.real" "\$@" >"$tmp/printed"
cat "$tmp/printed"
EOF
chmod +x "$hook"
session() {
  rm -f "$tmp/printed"
  (cd "$tmp/work" && clean "$@" timeout 60 "$droid" exec "say hi") >"$tmp/out" 2>&1 || true
  [ -f "$tmp/printed" ] || { cat "$tmp/out"; fail "the SessionStart hook did not run"; }
}
session
cmp -s "$tmp/printed" "$repo/plugins/pstack/hooks/session-start-droid.md" || fail "the hook did not print the Droid mandate"
echo "ok: a new session gets the Droid mandate"
session PSTACK_SESSION_HOOK=off
[ ! -s "$tmp/printed" ] || fail "PSTACK_SESSION_HOOK=off did not reach the hook"
echo "session hook: off" >"$tmp/home/.factory/pstack-models.md"
session
[ ! -s "$tmp/printed" ] || fail "the sheet did not turn the hook off"
echo "ok: the variable and the sheet each turn the hook off"
