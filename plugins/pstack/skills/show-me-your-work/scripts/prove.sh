#!/usr/bin/env bash
# Run a check and append its outcome to a show-me-your-work decision log (TSV).
# Usage: prove.sh <logfile> <phase> <decision> <why> -- <command> [args...]
# Writes the evidence and result cells from the run, so the row cannot claim
# more than the run showed, and exits with the command's status.
#
# Keep this script out of hooks/script-contracts.awk. Copilot runs the scripts
# listed there without asking, and this one runs any command.
set -euo pipefail

if [ "$#" -lt 6 ] || [ "$5" != "--" ]; then
	printf 'usage: prove.sh <logfile> <phase> <decision> <why> -- <command> [args...]\n' >&2
	exit 2
fi

logfile="$1" phase="$2" decision="$3" why="$4"
shift 5

revision=""
if head="$(git rev-parse --short HEAD 2>/dev/null)"; then
	revision=", commit $head"
	if [ -n "$(git status --porcelain)" ]; then
		revision="$revision with uncommitted changes"
	fi
fi

# The folder ignores itself, so the output stays out of `git status` as the log does.
proofs="${logfile%.tsv}-proof"
mkdir -p "$proofs"
[ -e "$proofs/.gitignore" ] || printf '*\n' > "$proofs/.gitignore"
output="$(mktemp "$proofs/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")"

# In a subshell, a builtin such as `exit` cannot end this script before the row
# is written.
status=0
( "$@" ) > "$output" 2>&1 || status=$?

# The output as text, without the zero bytes and the color codes.
plain() {
	LC_ALL=C tr -d '\000' < "$output" | LC_ALL=C sed $'s/\033\\[[0-9;:]*[A-Za-z]//g'
}

# Prefer the lines that count tests, because many runners print a duration or the
# failing tests after them. In the C locale, the mark Node.js puts in front of a
# line is not a letter.
counts='^[^[:alnum:]]*(Tests:? |test result: |(pass|fail) [0-9]+$|[0-9]+ ((pass|fail)(ed|ing)?([^[:alpha:]]|$)|examples?,))'
summary="$(plain | LC_ALL=C grep -aE "$counts" | tail -n 3 |
	LC_ALL=C sed -e 's/^[^[:alnum:]]*//' -e 's/[ =]*$//' -e 's/  */ /g')" || true
summary=${summary//$'\n'/, }
if [ -z "$summary" ]; then
	summary="$(plain | grep -a '[^[:space:]]' | tail -n 1)" || true
fi
if [ -n "$summary" ]; then
	result="exit $status: ${summary:0:200}"
else
	result="exit $status, no output"
fi

bash "$(dirname "$0")/log.sh" "$logfile" "$phase" "$decision" "$why" \
	"$output$revision, ran:$(printf ' %q' "$@")" "$result"

# A reader such as `head` can close the pipe early. That must not replace the
# command's status.
trap '' PIPE
{
	tail -n 5 "$output"
	printf 'prove.sh: %s\nprove.sh: full output in %s\n' "$result" "$output"
} 2>/dev/null || true
exit "$status"
