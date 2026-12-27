#!/bin/sh
# Claude Code and Droid. test-guard.awk refuses a shell command that runs a
# project's whole test suite, unless it carries the marker for a run the user
# asked for. Every other command gets no output, and so does every failure: this
# guard saves time, so it must never stop work.
# MiniMax Code reads the same hooks file, and no refusal was tried there.
[ -z "${MINIMAX_PLUGIN_ROOT:-}" ] || exit 0
repo=$(git rev-parse --show-toplevel 2>/dev/null) || repo=.
out=$(LC_ALL=C PSTACK_REPO="$repo" awk -f "${CLAUDE_PLUGIN_ROOT}/hooks/json.awk" -f "${CLAUDE_PLUGIN_ROOT}/hooks/test-guard.awk") || out=
[ -z "$out" ] || printf '%s\n' "$out"
exit 0
