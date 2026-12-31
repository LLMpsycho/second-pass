// Resolves the static self-hosted Hindsight connection from the operator's configuration.
// Anything that could change the bank, the access or the credential, and that this module cannot
// resolve, is `denied`. A message names a setting, never its value.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { denied, unavailable } from "./brain-error.mjs";
import { isInside } from "./repo-scope.mjs";

const MAX_CONFIG_BYTES = 1024 * 1024;
const OVERRIDE_SECTIONS = ["harnesses", "paths", "banks"];
const NESTED_SECTIONS = ["paths", "banks"];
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

function readConfig({ readEnv, home, checkoutRoot, worktree }) {
  const named = readEnv("HINDSIGHT_CONFIG");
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

function flag(config, readEnv, setting) {
  const fileValue = config[setting];
  if (fileValue !== undefined && fileValue !== null) {
    if (typeof fileValue !== "boolean") throw denied(`The Hindsight setting ${setting} must be true or false.`);
    return fileValue;
  }
  const raw = readEnv(FLAGS[setting]);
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
  for (const setting of ["mapPathToBank", "apiHeaders", "apiHeadersCommand"]) {
    const value = config[setting];
    const empty = value === undefined || value === null || value === "" ||
      (typeof value === "object" && Object.keys(value).length === 0);
    if (!empty) throw denied(`The Hindsight setting ${setting} is not supported by Brain. Remove it to use Brain with this configuration.`);
  }
  for (const section of OVERRIDE_SECTIONS) refuseSection(section, config[section]);
  // A harness entry is a configuration layer of its own: the plugin merges its banks and paths
  // sections into the effective configuration, so the same rule applies to them.
  for (const layer of Object.values(config.harnesses ?? {})) {
    for (const section of NESTED_SECTIONS) refuseSection(`${section} of a harnesses entry`, layer[section]);
  }
}

// Every entry of a section is an object, and none of them sets a field that Brain depends on.
function refuseSection(label, entries) {
  if (entries === undefined || entries === null) return;
  if (!isObject(entries)) throw denied(`The Hindsight section ${label} must be an object.`);
  for (const entry of Object.values(entries)) {
    if (!isObject(entry)) throw denied(`Each entry of the Hindsight section ${label} must be an object.`);
    const overridden = Object.keys(entry).find((name) => SENSITIVE_KEYS.has(name));
    if (overridden) throw denied(`The Hindsight section ${label} overrides ${overridden}. Brain cannot resolve that override.`);
  }
}

function token(config, readEnv) {
  for (const setting of ["apiToken", "apiTokenEnv"]) {
    if (config[setting] !== undefined && config[setting] !== null && typeof config[setting] !== "string") {
      throw denied(`The Hindsight setting ${setting} must be a string.`);
    }
  }
  if (!isBlank(config.apiToken)) return config.apiToken;
  // The Hindsight plugin trims the variable that apiTokenEnv names, so Brain sends the same token.
  const named = isBlank(config.apiTokenEnv) ? undefined : readEnv(config.apiTokenEnv);
  if (!isBlank(named)) return named.trim();
  const fallback = readEnv("HINDSIGHT_API_TOKEN");
  return isBlank(fallback) ? undefined : fallback;
}

export function resolveConnection({ readEnv, home, checkoutRoot, worktree }) {
  const config = readConfig({ readEnv, home, checkoutRoot, worktree });
  if (config.serverMode !== "self-hosted") throw denied('Brain supports only the Hindsight setting serverMode "self-hosted".');
  const url = apiUrl(config.apiUrl);
  if (isBlank(config.bankId) || /[{}]/.test(config.bankId)) {
    throw denied("The Hindsight setting bankId must be a fixed bank name. A template is dynamic bank routing.");
  }
  if (flag(config, readEnv, "disabled")) throw denied("Hindsight is disabled by its configuration. Enabling Brain does not override that.");
  if (flag(config, readEnv, "dynamicBankId")) throw denied("The Hindsight setting dynamicBankId routes by workspace. Brain needs a fixed bank.");
  if (flag(config, readEnv, "optInOnly")) throw denied("The Hindsight setting optInOnly is an opt-in policy that Brain cannot resolve.");
  refuseOverrides(config);
  return { apiUrl: url, bankId: config.bankId, token: token(config, readEnv), writable: flag(config, readEnv, "writeTools") !== false };
}
