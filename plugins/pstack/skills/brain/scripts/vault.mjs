#!/usr/bin/env node
import { runVault } from "./vault-store.mjs";

try {
  runVault(process.argv.slice(2));
} catch (error) {
  console.error(`pstack brain: ${error.message}`);
  process.exitCode = 1;
}
