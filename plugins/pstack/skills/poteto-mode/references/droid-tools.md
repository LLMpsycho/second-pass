# Droid tool mapping for pstack

Droid installs the pstack Claude Code plugin and translates it: the skills, the four plugin agents (as droids), and the hooks. The model sees Droid's own tools, so resolve each Claude tool a skill names here.

Droid lists skills and droids without a plugin prefix. Drop `pstack:` from every name a skill gives, so `pstack:poteto-mode` is `poteto-mode`.

## Tool actions

| pstack / Claude action | Droid equivalent |
|------------------------|------------------|
| Read a file | `Read` |
| Create a file (`Write`) | `Create`, or `ApplyPatch` where the session lists that instead, as it does for GPT models |
| Edit a file | `Edit`, or `ApplyPatch` in the same sessions |
| Run a shell command (`Bash`) | `Execute`. For a server or a long build, set `fireAndForget: true`. |
| Search file contents / find files | `Grep` and `Glob` |
| Fetch a URL (`WebFetch`) | `FetchUrl` |
| Search the web | `WebSearch` |
| Invoke a skill (the `Skill` tool, `/command`) | `Skill` with the bare name, as in `poteto-mode` |
| Dispatch a subagent (the `Agent`/`Task` tool) | `Task` with `subagent_type`, `description`, and `prompt`. For a role that names a model, see [Model names](#model-names). |
| Dispatch N parallel subagents in one turn | N `Task` calls in one response |
| Wait for a subagent result | End the turn. The report arrives on its own and wakes the session. |
| Continue a subagent (`SendMessage`) | `Task` with `resume` set to its task ID, once it has finished. To steer a running one, stop it first. |
| Stop a subagent (`TaskStop`) | `WaitFor` with the task ID and `action: "kill"`, or `TaskStop` where the session lists that instead |
| Track tasks (the todolist; `TaskCreate` / `TaskUpdate`, or `TodoWrite` on Claude Code) | `TodoWrite` with the whole list, one item `in_progress` |
| Ask the human a fixed-choice question (`AskUserQuestion`) | `AskUser`. A subagent or a `droid exec` run has no such tool. There, make the choice you can undo and say what you chose. |
| Schedule a self-paced re-invocation (`ScheduleWakeup`, the `loop` skill) | `loop_create` with a `prompt` and a `cron` schedule, or the user's `/loop <interval> <prompt>`. Where the session lists `loop_create`, count the session as able to wake itself while it stays open, and cancel the loop with `loop_cancel` when the work ends. Without it, as in `droid exec`, count it as unable to wake itself. |
| Call an MCP tool (`mcp__<server>__<tool>`) | `<server>__<tool>`. When the session lists it as deferred, load it with `ToolSearch` first. |
| Search Claude Code transcripts under `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/` | Droid keeps each session at `~/.factory/sessions/<encoded-cwd>/<session-id>.jsonl`, where the folder is the working directory with `/` written as `-`. `droid search` searches them. Do not read Claude Code's projects directory, which holds Claude Code history, not this session's. |
| Locate the Autopilot program store (`~/.claude/orchestrate/<slug>/`) | Use `pstack/orchestrate/<slug>/` under the Git common directory that [Resume storage](resume-storage.md) uses, for both the objective and the decision trail, so linked worktrees share the same store. |

## Subagent policy

poteto-mode's Subagents section sets Claude-specific defaults (`subagent_type: "pstack:poteto-agent"`, `run_in_background: true`). On Droid:

- The plugin's four agents are the droids `poteto-agent`, `comment-sicko`, `thermo-nuclear-review-subagent`, and `thermo-nuclear-code-quality-review-subagent`. Pass one as `subagent_type`. `general-purpose` maps to the built-in `worker`, and `Explore` to `explorer`.
- `poteto-agent` cannot find the `poteto-mode` skill on its own, since it searches Claude Code's plugin cache. Put the absolute path of `poteto-mode`'s `SKILL.md` in every `poteto-agent` brief, as poteto-mode asks.
- `Task` runs in the background by default, so `run_in_background: true` needs no field.
- `readonly: true` (reviewers, explorers, critics) has no field. Say in the prompt that the child must not change files, or dispatch `explorer`, whose tools are read-only, and check the diff anyway.
- `isolation: "worktree"` has no field: every child works in the session's directory. Before you dispatch a writer, create its worktree with `git worktree add` and name that path in the prompt, so the **swarm** skill's workers and the fan-out playbooks (`autopilot-full`, `autopilot-stack`) never share a checkout.
- A subagent cannot start another with `Task`, so do not hand one a skill that fans out.
- Keep the rest of the policy unchanged. Pass file pointers not inlined context, and review every subagent's diff yourself.

## Model names

Claude Code model aliases are not Droid model IDs. `droid exec --help` lists the IDs this machine offers, built-in ones such as `claude-opus-5-6` and the user's own, which start with `custom:`. The `Task` tool has no model or effort field, and a child runs on the session's model and effort unless its droid file or the user's subagent settings name another.

- The model sheet is `~/.factory/pstack-models.md`. Before a skill that needs a role model (`arena`, `interrogate`, `no-comments`, `poteto-mode`, `swarm`, `thermos`), read it.
- With no sheet, or for a role set to `inherit-parent` or `auto`, dispatch with `Task`. The role runs on the session's model.
- For a role that names a model, write the brief to a file outside the repository and run `PSTACK_SESSION_HOOK=off droid exec -m '<model>' -r <level> --cwd <directory> -f <brief>` through `Execute` with `fireAndForget: true`. The variable keeps the routing hook out of the child, which already has its brief. Quote the model, since a `custom:` ID can hold parentheses. The output arrives when the run exits.
- `droid exec` changes nothing without `--auto`, which suits a reviewer or a judge. A child that writes needs `--auto medium` and a worktree of its own as `--cwd`. Below `--auto high` the child has no `Task` tool, so fan out from this session.
- Pass the role's `@level`, or the sheet's `default effort`, as `-r`. `session` omits `-r`, so the run takes the model's own default.
- Roles that default to the worker model (`feature, refactoring`): the worker model the user chose.
- Roles that default to the strongest model (`strongest judgment`): the strongest model the user chose.
- Diverse-model panels (`arena`, `interrogate`): the adversarial signal comes from model diversity, so give each seat a model from another family. With no sheet, run the seats with `Task`, and note in the verdict that diversity was reduced and that `/setup-pstack` can set a panel.

`/setup-pstack` writes the sheet. On Droid, write only IDs that `droid exec --help` lists.

## Session routing hook

Droid runs the Claude Code plugin's `SessionStart` hook. The hook finds `DROID_PLUGIN_ROOT` in its environment and injects the poteto-mode mandate in Droid wording, which points here. It stays silent in a session that another session started, such as a `Task` subagent's, which Droid marks with `calling_session_id`. It reads `session hook` from the Droid sheet, at the path in [setup-pstack's runtime table](../../setup-pstack/references/runtimes.md); `session hook: off` there, or `PSTACK_SESSION_HOOK=off` in the environment, disables injection. The hook is a POSIX `sh` script. On Windows, Droid's documentation says plugin hooks run in Git Bash when Git for Windows is installed; without it the hook cannot run. Windows is untested.

Droid also runs the plugin's test guard before each `Execute` call, in subagents too. It refuses a command that runs a project's whole test suite. Name the test files instead. Only when the user asked for the full suite, end the command with `# full-suite: user asked`.

A skills-only installation does not include the hooks. Request `poteto-mode` explicitly or add a standing instruction to `AGENTS.md` in that case.

## Driver and bundled skills pstack references

The [driver policy](../SKILL.md#non-negotiables) selects the app driver. For skills and drivers named by these workflows, use these Droid equivalents:

| Skill or driver named in pstack | On Droid |
|---------------------------------|----------|
| `run` (drive a CLI/TUI to see a change work) | Run the app through `Execute` and observe the real output. For a terminal interface, use Droid's built-in `tuistory` skill. |
| Project UI driver | The project's own `verify` skill, or Droid's built-in `agent-browser` skill for a browser or Electron app. Do not claim done without observing the artifact. |
| `plugin-dev:skill-development` (Claude's SKILL.md authoring guidance) | No equivalent ships with Droid. Keep `name` plus `description` frontmatter and progressive disclosure. |
| `loop` (recurring/self-paced re-invocation, used by `babysit`) | `loop_create` or the user's `/loop` (see Tool actions). |

Project skills load from `.agents/skills/` or `.factory/skills/`, not from `.claude/skills/`. Where `create-verification-skill` or another skill writes a project skill under `.claude/skills/`, write it under `.agents/skills/` instead, and look there first. If the project also uses Claude Code, which reads only `.claude/skills/`, tell the user it needs a copy there.

## Per-skill notes

Most skills need only the tables above. These need one more mapping:

| Skill | On Droid |
|-------|----------|
| `setup-pstack` | The skill's [Other runtimes](../../setup-pstack/references/runtimes.md) table names the Droid sheet path, and its Droid section says which steps change. |
| `no-comments` | The `comment-sicko` dispatch is a `Task` call to the `comment-sicko` droid. |
| `thermos` | Both review dispatches are `Task` calls with the droids' bare names. |
| `swarm` | Each worker is a `Task` call. Give each writing worker its own worktree first (see Subagent policy). |
| `why` | Find MCP servers in the session's own tool list, not in Claude Code's MCP files. |
| `recall` | Read Droid's sessions, not `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/` (see Tool actions). `droid search` finds one by its text. |
| `reflect` | The transcript finder reads Claude Code's layout, so find this session under `~/.factory/sessions/` (see Tool actions), or work from the conversation in your context. A project skill goes under `.agents/skills/`, and a personal one under `~/.agents/skills/`. |
| `show-me-your-work` | Check the log against this session's own transcript under `~/.factory/sessions/`, not a Claude Code transcript. |
| `automate-me` | Draw on Droid's sessions (see Tool actions) and write the mode skill under `.agents/skills/`, or `~/.agents/skills/` for every project. |

## Vendored scripts

`skills/poteto-mode/scripts/` ships the `watch-pr` PR watcher and `worktree-audit.mjs`. These scripts use bun and Node.js and run the same on Droid; invoke them through `Execute`. They need `bun` and `gh`, or `origin` when the forge is Origin. Run `worktree-audit.mjs` with `node`, as its shebang does. The audit finds each worktree's last chat only in the transcript directories that exist (Claude Code, Codex, Pi, GitHub Copilot); it does not read Droid sessions. Before you remove a worktree it calls idle, look for a recent session in that worktree's folder under `~/.factory/sessions/`.

## Instructions file

Where a pstack skill says "your instructions file", on Droid that is `AGENTS.md` in the project, or `~/.factory/AGENTS.md` for every project. Droid also reads a project's `CLAUDE.md`.
