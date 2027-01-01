#!/usr/bin/env node
// The brain CLI: argv and stdin in, one JSON object and an exit code out. The use cases live in
// brain-store.mjs, which the OpenCode tools call directly.
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { contain, invalid } from "./brain-error.mjs";
import { get, list, save, status } from "./brain-store.mjs";
import { MAX_TEXT_BYTES } from "./record.mjs";
import { disableScope, enableScope, setDefault } from "./repo-scope.mjs";

const USAGE = `Usage: node brain.mjs <command>     (run it inside the project checkout)

Brain is on by default in a checkout whose origin names one GitHub repository.

  status                              report whether Brain is on here, and for which project
  disable [--default]                 operator: turn Brain off for this checkout
  enable [--repo <repo> | --default]  operator: turn Brain on for this checkout
                                      --default sets every checkout without a setting of its own
  list [--kind <kind>] [--query <text>]
  get <id> [--text]                   --text prints only the exact stored text
  save --kind <kind> --topic <topic> --title <title> [--source <pointer>]... [--supersedes <id>]...
       [--attempt <n>] [--provenance]  reads the exact text from standard input

Kinds: note, decision, principle, plan.
A correction is a save whose --supersedes names the current head of the same kind and topic.
Exit codes: 0 done, 1 refused or failed, 2 usage error, 3 pending (run the same command again).`;

const EXIT_CODES = { ok: 0, stored: 0, disabled: 0, pending: 3, failed: 1 };

class UsageError extends Error {}

async function readText() {
  if (process.stdin.isTTY) throw new UsageError("save reads the exact text from standard input.");
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_TEXT_BYTES) throw invalid(`The text on standard input is larger than ${MAX_TEXT_BYTES} bytes.`);
    chunks.push(chunk);
  }
  try {
    // ignoreBOM keeps a leading byte order mark, so the stored text equals the input bytes.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  } catch {
    throw invalid("The text on standard input is not valid UTF-8.");
  }
}

const changeDefault = (context, enabled) => ({ status: "ok", default: enabled ? "on" : "off", ...setDefault(context, enabled) });

const COMMANDS = {
  status: { options: {}, positionals: 0, run: (context) => status(context) },
  enable: {
    options: { repo: { type: "string" }, default: { type: "boolean" } },
    positionals: 0,
    run: (context, { values }) => {
      if (values.default && values.repo !== undefined) throw new UsageError("enable takes --repo or --default, not both.");
      if (values.default) return changeDefault(context, true);
      const { root, repo, project, tags, settings } = enableScope({ ...context, repo: values.repo });
      return { status: "ok", enabled: true, root, repo, project, tags, settings };
    },
  },
  disable: {
    options: { default: { type: "boolean" } },
    positionals: 0,
    run: (context, { values }) => values.default
      ? changeDefault(context, false)
      : { status: "ok", enabled: false, ...disableScope(context) },
  },
  list: {
    options: { kind: { type: "string" }, query: { type: "string" } },
    positionals: 0,
    run: (context, { values }) => list(context, values),
  },
  get: {
    options: { text: { type: "boolean" } },
    positionals: 1,
    run: (context, { positionals }) => get(context, { id: positionals[0] }),
    raw: (result, values) => (values.text ? result.record.text : undefined),
  },
  save: {
    options: {
      kind: { type: "string" },
      topic: { type: "string" },
      title: { type: "string" },
      source: { type: "string", multiple: true },
      supersedes: { type: "string", multiple: true },
      attempt: { type: "string" },
      provenance: { type: "boolean" },
    },
    positionals: 0,
    run: async (context, { values }) => {
      for (const name of ["kind", "topic", "title"]) {
        if (values[name] === undefined) throw new UsageError(`save needs --${name}.`);
      }
      return save(context, {
        kind: values.kind,
        topic: values.topic,
        title: values.title,
        text: await readText(),
        sources: values.source ?? [],
        supersedes: values.supersedes ?? [],
        attempt: values.attempt === undefined ? 1 : /^\d{1,4}$/.test(values.attempt) ? Number(values.attempt) : Number.NaN,
        provenance: values.provenance ?? false,
      });
    },
  },
};

async function main(argv) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, argv[0] ?? "") ? COMMANDS[argv[0]] : undefined;
  if (!command) throw new UsageError(argv.length ? `Unknown command: ${argv[0]}` : "A command is required.");
  let parsed;
  try {
    parsed = parseArgs({ args: argv.slice(1), options: command.options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error.message);
  }
  if (parsed.positionals.length !== command.positionals) {
    throw new UsageError(`${argv[0]} takes ${command.positionals} positional argument${command.positionals === 1 ? "" : "s"}.`);
  }
  const context = { directory: process.cwd(), readEnv: (name) => process.env[name], home: homedir(), remote: false };
  const result = await command.run(context, parsed);
  const raw = command.raw?.(result, parsed.values);
  process.stdout.write(raw ?? `${JSON.stringify(result, null, 2)}\n`);
  if (result.status === "failed") process.stderr.write(`pstack brain: ${result.message}\n`);
  return EXIT_CODES[result.status];
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`pstack brain: ${error.message}\n\n${USAGE}\n`);
    process.exitCode = 2;
  } else {
    const { code, message } = contain(error);
    const failure = { status: code, message };
    process.stdout.write(`${JSON.stringify(failure, null, 2)}\n`);
    process.stderr.write(`pstack brain: ${failure.message}\n`);
    process.exitCode = 1;
  }
}
