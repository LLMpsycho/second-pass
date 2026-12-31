// Resolves the static self-hosted Hindsight connection from the operator's configuration.
// Anything that could change the bank, the access or the credential, and that this module cannot
// resolve, is `denied`. No message names a value, only a key.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { denied, unavailable } from "./brain-error.mjs";
import { isInside } from "./repo-scope.mjs";

const MAX_CONFIG_BYTES = 1024 * 1024;
const OVERRIDE_SECTIONS = ["harnesses", "paths", "banks"];
const SENSITIVE_KEYS = new Set([
  "serverMode", "apiUrl", "apiPort", "apiToken", "apiTokenEnv", "apiHeaders", "apiHeadersCommand", "bankId",
  "dynamicBankId", "bankIdTemplate", "mapPathToBank", "resolveWorktrees", "optInOnly", "optInPaths", "requireGitRepo",
  "disabled", "writeTools", "bank",
]);
// A file value wins over its variable, as in the Hindsight plugin.
const FLAGS = {
  disabled: "HINDSIGHT_DISABLED",
  dynamicBankId: "HINDSIGHT_DYNAMIC_BANK_ID",
  optInOnly: "HINDSIGHT_OPT_IN_ONLY",
  writeTools: "HINDSIGHT_WRITE_TOOLS",
};

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isBlank = (value) => typeof value !== "string" || value.trim() === "";

function readConfig({ env, home, checkoutRoot, worktree }) {
  const named = env.HINDSIGHT_CONFIG;
  if (!isBlank(named) && !isAbsolute(named)) throw denied("HINDSIGHT_CONFIG must be an absolute path.");
  const path = isBlank(named) ? join(home, ".hindsight", "coding-agent.json") : named;
  let real;
  try {
    real = realpathSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      throw unavailable("No Hindsight configuration file was found. Set HINDSIGHT_CONFIG or create ~/.hindsight/coding-agent.json.");
    }
    throw denied("The Hindsight configuration file cannot be read.");
  }
  if ([checkoutRoot, worktree].some((directory) => directory && isInside(directory, real))) {
    throw denied("The Hindsight configuration file is inside the checkout. Workspace content cannot supply an endpoint or a credential.");
  }
  let config;
  try {
    const info = statSync(real);
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) throw new Error("not a regular file under 1 MiB");
    config = JSON.parse(readFileSync(real, "utf8"));
  } catch {
    throw denied("The Hindsight configuration file must be a regular JSON file under 1 MiB.");
  }
  if (!isObject(config)) throw denied("The Hindsight configuration file must hold a JSON object.");
  return config;
}

function flag(config, env, key) {
  const fileValue = config[key];
  if (fileValue !== undefined && fileValue !== null) {
    if (typeof fileValue !== "boolean") throw denied(`The Hindsight setting ${key} must be true or false.`);
    return fileValue;
  }
  const raw = env[FLAGS[key]];
  return isBlank(raw) ? undefined : ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function apiUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  const plain = url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  if (typeof value !== "string" || !plain) {
    throw denied("The Hindsight setting apiUrl must be an http or https URL without credentials, query or fragment.");
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

function refuseOverrides(config) {
  for (const key of ["mapPathToBank", "apiHeaders", "apiHeadersCommand"]) {
    const value = config[key];
    const empty = value === undefined || value === null || value === "" ||
      (typeof value === "object" && Object.keys(value).length === 0);
    if (!empty) throw denied(`The Hindsight setting ${key} is not supported by Brain. Remove it to use Brain with this configuration.`);
  }
  for (const section of OVERRIDE_SECTIONS) {
    const entries = config[section];
    if (entries === undefined || entries === null) continue;
    if (!isObject(entries)) throw denied(`The Hindsight section ${section} must be an object.`);
    for (const entry of Object.values(entries)) {
      if (!isObject(entry)) throw denied(`Each entry of the Hindsight section ${section} must be an object.`);
      const key = Object.keys(entry).find((name) => SENSITIVE_KEYS.has(name));
      if (key) throw denied(`The Hindsight section ${section} overrides ${key}. Brain cannot resolve that override.`);
    }
  }
}

function token(config, env) {
  for (const setting of ["apiToken", "apiTokenEnv"]) {
    if (config[setting] !== undefined && config[setting] !== null && typeof config[setting] !== "string") {
      throw denied(`The Hindsight setting ${setting} must be a string.`);
    }
  }
  if (!isBlank(config.apiToken)) return config.apiToken;
  const named = isBlank(config.apiTokenEnv) ? undefined : env[config.apiTokenEnv];
  if (!isBlank(named)) return named;
  return isBlank(env.HINDSIGHT_API_TOKEN) ? undefined : env.HINDSIGHT_API_TOKEN;
}

export function resolveConnection({ env, home, checkoutRoot, worktree }) {
  const config = readConfig({ env, home, checkoutRoot, worktree });
  if (config.serverMode !== "self-hosted") throw denied('Brain supports only the Hindsight setting serverMode "self-hosted".');
  const url = apiUrl(config.apiUrl);
  if (isBlank(config.bankId) || /[{}]/.test(config.bankId)) {
    throw denied("The Hindsight setting bankId must be a fixed bank name. A template is dynamic bank routing.");
  }
  if (flag(config, env, "disabled")) throw denied("Hindsight is disabled by its configuration. Enabling Brain does not override that.");
  if (flag(config, env, "dynamicBankId")) throw denied("The Hindsight setting dynamicBankId routes by workspace. Brain needs a fixed bank.");
  if (flag(config, env, "optInOnly")) throw denied("The Hindsight setting optInOnly is an opt-in policy that Brain cannot resolve.");
  refuseOverrides(config);
  return { apiUrl: url, bankId: config.bankId, token: token(config, env), writable: flag(config, env, "writeTools") !== false };
}
