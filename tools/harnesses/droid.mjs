import { code, PLUGIN } from "../plugin.mjs";
import { OFF_CASES, panelSkills, READ_SHEET_SH, roleSkills, SESSION_START_SH, tierRoles } from "./shared.mjs";

// Droid reads a native .factory-plugin/ manifest before the Claude Code one,
// and then takes subagents from droids/ alone. pstack ships only the Claude
// Code layout, which Droid translates as it installs the plugin.
export function validateDroidPackage({ pathExists }) {
  for (const native of [".factory-plugin", "droids"]) {
    if (pathExists(`${PLUGIN}/${native}`)) {
      throw new Error(`${PLUGIN}/${native}: Droid reads this instead of translating the Claude Code plugin, so it would stop loading pstack's agents/`);
    }
  }
}

export function droidModelNamesSection(models) {
  return (
    "Claude Code model aliases are not Droid model IDs. `droid exec --help` lists the IDs this machine offers, built-in ones such as " +
    "`claude-opus-5-6` and the user's own, which start with `custom:`. The `Task` tool has no model or effort field, and a child " +
    "runs on the session's model and effort unless its droid file or the user's subagent settings name another.\n\n" +
    "- The model sheet is `~/.factory/pstack-models.md`. Before a skill that needs a role model " +
    `(${roleSkills(models).map(code).join(", ")}), read it.\n` +
    "- With no sheet, or for a role set to `inherit-parent` or `auto`, dispatch with `Task`. The role runs on the session's model.\n" +
    "- For a role that names a model, write the brief to a file outside the repository and run " +
    "`PSTACK_SESSION_HOOK=off droid exec -m '<model>' -r <level> --cwd <directory> -f <brief>` through `Execute` with " +
    "`fireAndForget: true`. The variable keeps the routing hook out of the child, which already has its brief. Quote the model, since a " +
    "`custom:` ID can hold parentheses. The output arrives when the run exits.\n" +
    "- `droid exec` changes nothing without `--auto`, which suits a reviewer or a judge. A child that writes needs `--auto medium` and a " +
    "worktree of its own as `--cwd`. Below `--auto high` the child has no `Task` tool, so fan out from this session.\n" +
    "- Pass the role's `@level`, or the sheet's `default effort`, as `-r`. `session` omits `-r`, so the run takes the model's own default.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): the strongest model the user chose.\n` +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity, so give each seat a model ` +
    "from another family. With no sheet, run the seats with `Task`, and note in the verdict that diversity was reduced and that " +
    "`/setup-pstack` can set a panel.\n\n" +
    "`/setup-pstack` writes the sheet. On Droid, write only IDs that `droid exec --help` lists."
  );
}

export default {
  id: "droid",
  install: "droid",
  name: "Droid",
  routing: "hook",
  envOptOut: "always",
  mapping: "droid-tools.md",
  modelNames: droidModelNamesSection,
  windowsHook: {
    form: "unknown",
    file: "hooks/hooks.json",
    why: "Droid's docs say plugin hooks run in Git Bash when Git for Windows is installed and in cmd.exe otherwise, and cmd.exe cannot run the .sh script; neither was tried",
  },
  sheetReaders: [{ file: SESSION_START_SH, through: [READ_SHEET_SH], cases: "tests/session-hook.test.mjs" }],
  reflect: { folder: "`.agents/skills/`", stated: "load from `.agents/skills/` or `.factory/skills/`, not from `.claude/skills/`" },
  sessionHookOff: { form: "silent", cases: OFF_CASES },
  wakeUp: [
    { when: "a session that lists `loop_create`", answer: "able", stated: "count the session as able to wake itself while it stays open" },
    { when: "`droid exec`, or any session without `loop_create`", answer: "unable", stated: "count it as unable to wake itself" },
  ],
  // Droid translates this manifest, agents/, and hooks/hooks.json on install,
  // so the build has no manifest or hooks file of its own.
  manifest: `${PLUGIN}/.claude-plugin/plugin.json`,
  validate: validateDroidPackage,
  // No hookSchema, because Claude Code's row already has this file checked.
  hookSources: () => ["hooks/hooks.json"],
  mandate: "hooks/session-start-droid.md",
};
