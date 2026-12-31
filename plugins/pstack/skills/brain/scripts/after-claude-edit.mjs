import { syncAfterEdit } from "./vault-store.mjs";

try {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) break;
    chunks.push(chunk);
  }
  if (bytes <= 2 * 1024 * 1024) {
    const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    syncAfterEdit(event.cwd, event.tool_input?.file_path);
  }
} catch {
  console.error("pstack brain: could not refresh the index. Run /brain to check it.");
  process.exitCode = 1;
}
