# second-pass

second-pass is [pstack-claude](https://github.com/michael-denyer/pstack-claude) with these additions:

- **`/improve`** finds what is worth changing in a codebase that already works. It picks where to look from evidence, tries to disprove each idea, and keeps only the changes it can prove.
- **[Empirical research](#empirical-research)** tests whether a specific proposal is worth adopting.
- **[Brainmaxxing](#brainmaxxing)** keeps verified project knowledge as immutable records in your Hindsight bank, which pstack can consult across sessions.
- **Droid support** installs the plugin on Factory's Droid with `droid plugin`.

The plugin it installs is still named `pstack`, so every pstack command works as before.

![pstack — Plan, Delegate, Verify — supporting Claude Code, Codex, Pi, Copilot, OpenCode, Antigravity, Muse, Vibe, OMP, Kimi, Grok, MiniMax, and more.](assets/pstack-header.png)

Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) is an opinionated Cursor skill stack that improves agent outcomes. This is a port for Claude Code, Codex, Pi, GitHub Copilot, Muse, and other agent harnesses. It tracks upstream and also carries named policy forks, each declared in [`tools/forks.json`](tools/forks.json).

Tell `poteto-mode` your goal and it will invoke the correct workflow for the task. It keeps your code concise, simple and verified.

For concurrency bugs and invariants that tests cannot reach, `/create-formal-verification-skill` picks the riskiest property in your code, verifies it with a tool that fits, and leaves a project skill the next agent reruns. The separate [agent-formal-verify](https://github.com/michael-denyer/agent-formal-verify) plugin goes deeper on the method, with guided TLA+ model checking, Lean proofs, and Kani for Rust.

## Empirical research

Use [`/empirical-research`](plugins/pstack/skills/empirical-research/SKILL.md) when you have a proposal to test. For example, ask:

> Should we replace the current Markdown parser? Check whether the proposed parser preserves our existing links and frontmatter.

The skill compares the proposal with current behavior using your project's goals and constraints. It runs the cheapest check that could rule the proposal out, then tests the strongest case against its initial verdict. You get one recommendation: **adopt**, **adapt**, **reject**, or **escalate**, with the evidence and what could change the answer. A verdict does not start implementation.

Use `/improve` when you want pstack to find what is worth changing. On OpenCode, invoke `@pstack-empirical-research`; on Claude Code, use `/pstack:empirical-research`. The skill comes from [Dan McAteer's `empirical-research`](https://github.com/DannyMac180/skills/tree/main/empirical-research).

## Brainmaxxing

Use [Brainmaxxing](https://github.com/poteto/brainmaxxing) to carry verified project decisions, design rules, and codebase gotchas into future sessions. pstack saves each one as an immutable record in your self-hosted [Hindsight](https://hindsight.ai/oss/) bank, so every checkout of the repository reads the same records. Brainmaxxing is on by default once Hindsight is configured, and you can [turn it off](#turn-brainmaxxing-off).

1. Set up your Hindsight configuration. pstack reads the file that `HINDSIGHT_CONFIG` names, or `~/.hindsight/coding-agent.json`. The file needs `"serverMode": "self-hosted"`, a top-level `apiUrl`, and a fixed `bankId`.
2. Work in a Git checkout whose `origin` names one GitHub repository. Brainmaxxing is then on, with no command to run. Poteto mode looks for relevant records when it starts a task.
3. Ask pstack to remember a verified fact, such as which package smoke test to run before release. On OpenCode, use `@pstack-brain remember ...`. On Claude Code, use `/pstack:brain remember ...`. pstack saves a record only when you ask it to save that exact text, or when you approve the text it proposes. Poteto mode and `/recall` can find the record in a later session.

| Skill | Use it to |
| --- | --- |
| `/brain` | Find a record, save one, correct one, or turn the brain off or on. |
| `/reflect` | Propose durable records from the current session. |
| `/ruminate` | Find recurring lessons in a bounded set of past sessions from this worktree. |
| `/meditate` | Check for stale or duplicate records and conflicts with project guidance. |
| `/brain-plan` | Write a phased plan grounded in the project's verified decisions, and save it when you approve. |
| `/brain-review` | Review a diff or plan against those decisions and current code. |

A record is a note, a decision, a principle, or a plan, and it never changes. To correct one, pstack saves a new revision that supersedes it, and nothing is deleted. Reflection, history review, and audits propose records and corrections for your approval. pstack treats a record as evidence, so current source and project instructions win. It does not save secrets, personal data, customer data, or raw transcripts.

A linked worktree that Git registered with `git worktree add` uses the setting of its main checkout. Another clone of the same repository reads the same records, and a fork has its own. A checkout without a single GitHub `origin` stays off until you name its repository, such as `github.com/owner/name`, which pstack passes as `enable --repo <repo>`.

### Turn Brainmaxxing off

Ask pstack to **turn the brain off for this checkout**, or to turn it off by default. pstack runs the [brain CLI](plugins/pstack/skills/brain/scripts/brain.mjs), which you can also run yourself as `node <path to brain.mjs> <command>`.

| Command | Effect |
| --- | --- |
| `disable` | Turns Brainmaxxing off for this checkout and its linked worktrees. Another clone, or this one after you move or rename it, follows the default. |
| `enable` | Turns it on for this checkout, and binds the checkout to its current repository. If `origin` changes later, pstack refuses to read or save until you run `enable` again. |
| `disable --default` | Turns it off for every checkout where you did not run `enable`. |
| `enable --default` | Turns it on again for every checkout where you did not run `disable`. |

While Brainmaxxing is off, pstack sends nothing to the bank, and your records stay there. Your choices are files under `${XDG_CONFIG_HOME:-~/.config}/pstack/`, outside every checkout, so a repository cannot change them. Each command prints the file it wrote. If you set `XDG_CONFIG_HOME`, set it to the same value for your terminal and your agent, or the agent does not see your choice. Brainmaxxing also stays off when Hindsight is not configured, or when its `disabled` or `optInOnly` setting is on.

### Requirements and scope

Brainmaxxing needs Git 2.36 or later, Node, and the Hindsight configuration from step 1. Leave Hindsight's operation retention at its default, which keeps every operation record: pstack reads those records to decide whether a retry of a save may send. A token is optional. pstack takes it from `apiToken`, then from the variable that `apiTokenEnv` names, then from `HINDSIGHT_API_TOKEN`. pstack honors Hindsight's `disabled` and `writeTools: false` settings. It refuses a configuration that it cannot resolve: dynamic bank routing, an opt-in policy, custom auth headers or commands, and per-harness, per-path, or per-bank overrides of the connection or the access. When you ask for a record and Brainmaxxing cannot read or save it, pstack reports that and continues the task. It never writes a file in place of a record. `/ruminate` reports when it cannot verify the runtime's session history.

Three tags scope a project's records inside the bank: `project:<name>`, `repo:<host>/<owner>/<name>`, and `pstack:brain`. The tags limit what Brainmaxxing reads. They are not access control. Hindsight's global recall, its generated pages, and anyone with direct access to the bank can still reach a record.

On OpenCode, pstack reads and saves through native tools with separate permissions, `pstack_brain_read` and `pstack_brain_write`. OpenCode's default agent allows both without asking, so only pstack's instructions make the agent wait for your approval before a save. To make OpenCode ask you as well, add this to `opencode.json`:

```json
{ "permissions": [{ "action": "pstack_brain_write", "resource": "*", "effect": "ask" }] }
```

After a denial pstack stops, and it does not use the command line in place of the tool. On other runtimes, pstack runs the [brain CLI](plugins/pstack/skills/brain/scripts/brain.mjs) with Node.

pstack no longer reads or writes a `brain/` directory. A vault from an earlier release stays as it is, and this release does not import it.

## Built for Claude Code

This port translates upstream's Cursor skills for Claude Code before installation. [Upstream's Claude Code install](https://github.com/cursor/plugins/tree/b87eb86/harness/pstack/claude-code) asks agents to translate Cursor names at runtime, using extra tokens and relying on them to apply the mapping correctly. This port also adds a SessionStart hook that routes tasks to `poteto-mode`.

## Install

This plugin is also named `pstack`, so it replaces the original. If the original is installed, remove it first. On Claude Code or Droid:

```shell
claude plugin uninstall pstack@pstack-claude
droid plugin uninstall pstack@pstack-claude
```

On any other agent, use its own command to remove a plugin. With both installed, an agent may load either copy of a skill without a warning.

### Any harness: one command

```shell
npx github:LLMpsycho/second-pass
```

Or run the installer from a checkout:

```shell
node installer/bin/open-pstack.mjs
```

The installer needs Node 20 or later. It finds the agent harnesses on your `PATH` and shows a picker. Press Enter to install into the ones it found, or choose others by number or id, then confirm the planned steps. It runs the same recipe as each harness's section below.

| Option | Effect |
| --- | --- |
| `--only claude,pi` | Install into the named harnesses without the picker. Each section below gives its id. |
| `--yes` | Install into every detected harness without asking. |
| `--dry-run` | Print every step without running or writing anything. |
| `--list` | Show each harness id and whether it was detected. |

The shared `~/.agents/skills` directory (id `skills`) is never chosen by default, because Codex and OpenCode read it as well as their own plugin and would load each skill twice. Choose it for Gemini CLI, Prime Agent, or DeepSeek Harness.

Muse, Grok Build, MiniMax Code, Antigravity, Vibe, Freehand, and the shared skills directory install from a local copy of the plugin, so no clone is needed. `open-pstack` stages the copy that ships with it at `~/.local/share/open-pstack/pstack`, or under `XDG_DATA_HOME` when that is set, and stages a copy without `agents/` at `pstack-agy` beside `pstack` for Antigravity. To update, run the same command again, or `git pull` first in a checkout. That refreshes the staged copy, so the skill links pick up the new version and any new skills. Plugins that a harness installed itself update through that harness, as its section below describes. See [Install with open-pstack](docs/reference.md#install-with-open-pstack) for uninstalling.

To see which version you have, look at the description of `poteto-help` in your agent's skill list, or ask `/poteto-help which version do I have?`.

### One harness at a time

<details>
<summary><strong>Claude Code</strong></summary>

Run in Claude Code 2.1.295 or later:

```text
/plugin marketplace add LLMpsycho/second-pass
/plugin install pstack@second-pass
```

Claude Code leaves auto-update off for third-party marketplaces, so pstack stays on the version you installed. To turn it on, run `/plugin`, open the **Marketplaces** tab, select `second-pass`, and choose **Enable auto-update**. To update once by hand, run `claude plugin update pstack@second-pass`.

Or: `npx github:LLMpsycho/second-pass --only claude`.

</details>

<a id="codex"></a>
<details>
<summary><strong>Codex</strong></summary>

Run in your terminal:

```shell
codex plugin marketplace add LLMpsycho/second-pass
codex plugin add pstack@second-pass
```

Invoke a skill by typing `$` and its name, such as `$poteto-mode` or `$babysit`, then choosing its entry, which inserts `$pstack:<name>`. `/skills` lists every skill.

Or: `npx github:LLMpsycho/second-pass --only codex`.

</details>

<details>
<summary><strong>Pi</strong></summary>

Run in your terminal, with Pi 1.5.1 or later:

```shell
pi install git:github.com/LLMpsycho/second-pass
```

The package loads the skills and the pstack Pi extension, which adds the subagent, question, and wake-up tools the skills use, plus `/loop` and the routing instruction. Invoke a skill with `/skill:<name>`.

Or: `npx github:LLMpsycho/second-pass --only pi`.

</details>

<details>
<summary><strong>GitHub Copilot</strong></summary>

Run in your terminal:

```shell
copilot plugin marketplace add LLMpsycho/second-pass
copilot plugin install pstack@second-pass
```

This installs pstack for the Copilot CLI and the GitHub Copilot app, which share `~/.copilot`. Start a new session afterwards. Copilot ships no default pstack models, so the first skill that needs one runs `setup-pstack` to pick from the models your account lists, and later sessions reuse that choice.

The Copilot build is tested on Copilot CLI 1.0.87 through 1.0.92. On those versions the routing hook's context reaches the session alongside other plugins' session-start context. If a later version keeps only one plugin's context, `setup-pstack` offers a [standing instruction](plugins/pstack/skills/setup-pstack/copilot.md#wire-it-in) for `~/.copilot/copilot-instructions.md` instead. On 1.0.92, once the CLI caches its computer-use experiment assignment, `copilot -p` sessions list no plugin skills and a `skill` call returns "Skill not found". Interactive sessions, the hooks, and the agents are unaffected.

Or: `npx github:LLMpsycho/second-pass --only copilot`.

</details>

<details>
<summary><strong>Droid</strong></summary>

Run in your terminal:

```shell
droid plugin marketplace add LLMpsycho/second-pass
droid plugin install pstack@second-pass --scope user
```

Start a new session afterwards. Droid translates the Claude Code plugin as it installs it, so you get the skills, the four agents as droids, and the routing hook. Droid lists them without a prefix, so invoke a skill with `/<name>`, such as `/poteto-mode`. Droid keeps one of two skills with the same name, so remove any other plugin or skills copy of pstack first (`droid plugin uninstall <plugin>@<marketplace>`). Every role runs on your session's model until `/setup-pstack` saves other choices.

To update, run `droid plugin update pstack@second-pass`. Tested on Droid 1.42.0 on Linux; Windows is untested.

Or: `npx github:LLMpsycho/second-pass --only droid`.

</details>

<details>
<summary><strong>Muse</strong></summary>

Run in your terminal:

```shell
git clone https://github.com/LLMpsycho/second-pass
cd second-pass
muse plugins install ./plugins/pstack
muse plugins approve pstack
```

The first command installs the native Muse plugin bundle. The second approves its `SessionStart` hook and agent definitions, which Muse runs only after approval. Start a new session afterwards. Invoke a skill with `/<name>` (for example `/poteto-mode`), which Muse lists for each user-invocable skill.

Or, without a clone: `npx github:LLMpsycho/second-pass --only muse`.

</details>

<details>
<summary><strong>OMP</strong></summary>

Run in your terminal:

```shell
omp plugin marketplace add LLMpsycho/second-pass
omp plugin install --scope user pstack@second-pass
```

Restart OMP after installing, disabling, or uninstalling pstack. OMP 18.16.0 shares one plugin cache across scopes, so an upgrade or removal can affect other installations; inspect their source and scope before changing them. See [OMP issue 16827](https://github.com/can1357/oh-my-pi/issues/16827).

Or: `npx github:LLMpsycho/second-pass --only omp`.

</details>

<details>
<summary><strong>Kimi Code CLI</strong></summary>

After a release containing `kimi.plugin.json` is published, close other Kimi sessions and install it in a fresh Kimi Code CLI session:

```text
/plugins install https://github.com/LLMpsycho/second-pass
/reload
```

To test an unreleased checkout, use `/plugins install /absolute/path/to/second-pass` instead, followed by `/reload`; Kimi copies the whole checkout, including Git metadata and local files, so use a clean, reviewed copy. To update, close other Kimi sessions, reinstall from the same source in a fresh session, and run `/reload`. Invoke a skill as `/skill:pstack:poteto-mode`; see the [Kimi mapping](plugins/pstack/skills/poteto-mode/references/kimi-tools.md) for tool guidance.

`npx github:LLMpsycho/second-pass --only kimi` prints these steps; Kimi installs plugins only from inside a session.

</details>

<details>
<summary><strong>Grok Build</strong></summary>

```shell
git clone https://github.com/LLMpsycho/second-pass
cd second-pass
grok plugin install "$PWD/plugins/pstack" --trust
grok plugin enable pstack
```

Start a new session and use `/poteto-mode` to load the skill explicitly. To update a local install, quit Grok sessions, inspect `grok plugin details pstack` and back up any edits in the installed copy, pull the checkout, run `grok plugin uninstall pstack --keep-data`, and repeat the last two commands. If pstack was disabled, disable it again before restarting. `grok plugin update` does not refresh a local install.

Or, without a clone: `npx github:LLMpsycho/second-pass --only grok`.

</details>

<details>
<summary><strong>MiniMax Code</strong></summary>

For a first install, check that `${MINIMAX_DATA_DIR:-$HOME/.minimax}/plugins/pstack` does not already exist. Then run in your terminal:

```shell
git clone https://github.com/LLMpsycho/second-pass
cd second-pass
mkdir -p "${MINIMAX_DATA_DIR:-$HOME/.minimax}/plugins"
cp -R plugins/pstack "${MINIMAX_DATA_DIR:-$HOME/.minimax}/plugins/pstack"
```

MiniMax Code loads each directory under `plugins/` in its data directory as a local plugin, and reads pstack through its Claude Code reader with the skills, agents, and routing hook. `mcode plugin list` shows it as `pstack@local`. To update, record its enabled state, quit every `mcode` process, and move `plugins/pstack` to an unused path outside `plugins/`. Run `git pull` and the `cp` line again. Check `mcode plugin list` and restore the previous enabled state if needed.

Or, without a clone: `npx github:LLMpsycho/second-pass --only minimax`.

</details>

<details>
<summary><strong>OpenCode 2</strong></summary>

Install, check, or update the native Git package using [OpenCode's plugin commands](https://opencode.ai/docs/plugins/#manage):

```bash
opencode plugin add 'github:LLMpsycho/second-pass#main'
opencode plugin check 'github:LLMpsycho/second-pass#main'
opencode plugin update 'github:LLMpsycho/second-pass#main'
```

`plugin add` writes to the global OpenCode config. A branch reference such as `#main` follows that branch; a full commit hash pins the installed revision. If a check immediately after installation reports no package plugins, wait for the server to load it and check again.

If you previously installed pstack skills into `~/.agents/skills`, inspect the links and remove only those pointing to your pstack checkout before using the plugin.

The plugin registers `pstack-` skill IDs, registers the bundled agents as subagents under their Claude Code names, such as `pstack:poteto-agent`, and adds routing in root sessions. If routing is missing, run `opencode api get /api/skill` and check that each `pstack-` path belongs to this plugin. Resolve any conflicting skill before manually invoking that ID. Use `session hook: off` in the OpenCode model sheet to disable routing only. To disable the whole plugin for a project, add `"-pstack"` to that project's `plugins` array. To uninstall the Git package, use `opencode plugin remove` with the exact configured specifier. OpenCode 1 is unsupported. See the [OpenCode mapping](plugins/pstack/skills/poteto-mode/references/opencode-tools.md).

Or: `npx github:LLMpsycho/second-pass --only opencode`.

For a local install, add the **checkout directory** to the existing `plugins` array in your global or project `opencode.json(c)`. OpenCode reads the `./server` export from the checkout's `package.json`. Relative paths resolve from the config file. Use a directory, not a path to `index.js`. For example:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["../second-pass"]
}
```

To uninstall a local plugin, remove its entry from `plugins`. OpenCode watches config for changes. Use `opencode reload` if updates to a local checkout do not take effect.

</details>

<details>
<summary><strong>Antigravity (agy)</strong></summary>

Run in your terminal:

```shell
npx github:LLMpsycho/second-pass --only agy
```

Or from a local checkout (Node 20+):

```shell
git clone https://github.com/LLMpsycho/second-pass
cd second-pass
node installer/bin/open-pstack.mjs --only agy
```

This stages a copy of `plugins/pstack` without top-level `agents/` and installs the native Antigravity plugin bundle (`skills` and `SessionStart` routing hook) into `~/.gemini/config/plugins/pstack`. [`agy-tools.md`](plugins/pstack/skills/poteto-mode/references/agy-tools.md) runs pstack's own agents on Antigravity's built-in `self` and `research` instead of plugin agents.

</details>

<details>
<summary><strong>Vibe</strong></summary>

Run in your terminal:

```shell
npx github:LLMpsycho/second-pass --only vibe
```

Or from a local checkout (Node 20+):

```shell
git clone https://github.com/LLMpsycho/second-pass
cd second-pass
node installer/bin/open-pstack.mjs --only vibe
```

Vibe's native plugin format needs its manifest at the plugin root, so the installer stages the shared tree and overlays `vibe/plugin.json` and `vibe/ai.mistral.vibe/` at the root. The plugin then registers each skill as `pstack:<name>`, adds the poteto-mode mandate at session start, and loads the four bundled agents as subagent configurations. See the [Vibe mapping](plugins/pstack/skills/poteto-mode/references/vibe-tools.md).

Vibe keeps its plugins under `$VIBE_HOME/plugins` when `VIBE_HOME` is set, and under `~/.vibe/plugins` otherwise. Set `VIBE_HOME` to an absolute path or one that starts with `~/`, or with `~\` on Windows. The installer and session-start hook expand a leading `~` and ignore any other relative value, printing a warning when they fall back to `~/.vibe`. To update, rerun `npx github:LLMpsycho/second-pass --only vibe` (or `git pull` and `node installer/bin/open-pstack.mjs --only vibe`), which stages a fresh copy and swaps it in atomically, then run `/reload-plugins` in a session to pick up the change.

</details>

<a id="freehand"></a>
<details>
<summary><strong>Freehand</strong></summary>

With [Freehand](https://github.com/microsoft/FreeHand#install) on your PATH, run:

```shell
npx github:LLMpsycho/second-pass --only freehand
```

Or from a local checkout (Node 20+):

```shell
node installer/bin/open-pstack.mjs --only freehand
```

The installer links pstack's skills into `~/.freehand/skills/` or `$FREEHAND_HOME/skills/`. Use an absolute `FREEHAND_HOME` for a custom location that works from every project. Run `freehand skills` to confirm discovery, then enter `/poteto-mode` in a fresh session. The [Freehand mapping](plugins/pstack/skills/poteto-mode/references/freehand-tools.md) covers manual skill invocation and the limits on delegation and routing.

</details>

<a id="deepseek-harness"></a>
<details>
<summary><strong>DeepSeek Harness (skills-only)</strong></summary>

Use the [shared skills installation](#other-harnesses) below to link each pstack skill directory into `~/.agents/skills/`, which DSH discovers by default. Ask for `poteto-mode` by name and use the [DSH mapping](plugins/pstack/skills/poteto-mode/references/dsh-tools.md), regardless of the model provider. This skills-only installation adds no native DSH bundle, Pi extension, routing hook, or role sheet.

Or, without a clone: `npx github:LLMpsycho/second-pass --only skills`.

</details>

<a id="other-harnesses"></a>
<details>
<summary><strong>Other harnesses</strong></summary>

Gemini CLI, Prime Agent, DeepSeek Harness skills-only installs, and skills-only Codex installs read skills from `~/.agents/skills/`. Run in your terminal:

```shell
git clone https://github.com/LLMpsycho/second-pass
cd second-pass
mkdir -p ~/.agents/skills
for s in plugins/pstack/skills/*/; do
  target=~/.agents/skills/"$(basename "$s")"
  test -e "$target" || test -L "$target" || ln -s "$(pwd)/$s" "$target"
done
```

To update, run `git pull` in the clone, then run the `for` loop again to link skills added since the last run. These installs have no routing hook, so ask for `poteto-mode` by name or add a standing instruction to the harness's instruction file. See [shared installation](docs/reference.md#shared-skills-installation) for per-harness notes and uninstalling.

Or, without a clone: `npx github:LLMpsycho/second-pass --only skills`.

</details>

### Configure

pstack provides automatic routing on Claude Code, Codex, Pi, GitHub Copilot, Droid, Muse, MiniMax Code, Antigravity, OMP, Kimi Code CLI, OpenCode 2, and Vibe. The runtimes deliver the instruction at different points: Kimi adds it while the plugin is enabled, OMP adds it before each main-agent turn, and OpenCode adds it at each model step in root sessions. Grok Build exposes a routing hint through a skill description; the model may not follow it. Codex requires hook trust through `/hooks`, and Muse requires `muse plugins approve pstack`. Other harnesses have no automatic routing.

Run `setup-pstack` to turn automatic routing on or off, change model defaults, or set a reasoning effort per role (`arena runners: opus @xhigh, fable @max`). On OMP, the session hook setting applies globally across profiles; on Kimi, enable or disable the plugin to control routing. See the [routing reference](docs/reference.md#automatic-routing).

On Claude Code and Droid, the plugin refuses a command that runs a project's whole test suite and tells the agent to run only the tests for what it changed. Ask for the full suite when you want it. The [test guard reference](docs/reference.md#test-guard) covers its settings and limits.

## Getting started

```text
Use poteto-mode to fix the search filter resetting when I change pages.
```

For a bug, it reproduces the failure, uses `how` and `why` to investigate, delegates the fix, then reruns the failing case. If the fix crosses a function boundary, it brings in `architect` before implementation. You receive the fix and the failing and passing evidence.

A localized bug with a demonstrated cause can use the [focused-fix exception](plugins/pstack/skills/poteto-mode/playbooks/bug-fix.md#focused-fix-exception). One delegate investigates and implements the correction when it preserves existing interfaces and state semantics and has a focused regression check. Reproduction, verification, and required independent review still apply; a small patch alone does not qualify.

[Other playbooks](plugins/pstack/skills/poteto-mode/SKILL.md#playbooks) cover planning, features, refactoring, performance issues, investigations, prototypes, PR maintenance, shipping, and longer projects.

![poteto-mode on Claude Code, Codex, and Pi turns a request into verified work. Choose a playbook, plan and delegate with architect, arena, or swarm, then review and verify with interrogate, tests, and measurements. Project playbooks customize the workflow, and setup-pstack configures the model and reasoning effort per role. Supporting skills include how, why, and unslop.](assets/pstack-overview.png)

## Details

- [Skills and slash commands](docs/reference.md#slash-commands)
- [Runtime setup](docs/reference.md#runtime-support)
- [Models and dependencies](docs/reference.md#configuration-and-dependencies)
- [Maintenance and port scope](docs/reference.md#maintenance)

## Data handling

pstack has no server or telemetry. Anything its skills ask your agent to read, including session transcripts, goes to your model provider. Scripts run locally, and PR tools use your GitHub CLI login.

This port has no automatic agent-diary reporting or diary opt-in setting. For a local decision trail, ask for [`show-me-your-work`](plugins/pstack/skills/show-me-your-work/SKILL.md). Longer or unattended workflows also invoke it. The trail stays uncommitted by default. If the trail is committed and pushed to a shared PR, anyone with access to the PR can read it.

To share feedback, submit a short, manually reviewed report through [GitHub issues](https://github.com/LLMpsycho/second-pass/issues). Include the pstack version, runtime, relevant workflow, and observed result. Remove credentials, customer data, private repository links, and sensitive log or configuration values before posting; share a summary instead of raw transcripts.

## Contributing

Thanks for helping make this port better. Bug reports, documentation fixes, and runtime improvements are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks and where your change belongs. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

This repository is [MIT-licensed](LICENSE). It is built on [pstack-claude](https://github.com/michael-denyer/pstack-claude), © 2026 Michael Denyer. Original pstack © 2026 Lauren Tan; imported cursor-team-kit and thermos skills © 2026 Cursor; imported `empirical-research` skill © 2026 Dan McAteer. See [LICENSE-cursor-team-kit](LICENSE-cursor-team-kit), [LICENSE-dannymac180-skills](LICENSE-dannymac180-skills), [LICENSE-thermos](LICENSE-thermos), and [NOTICE.md](NOTICE.md).
