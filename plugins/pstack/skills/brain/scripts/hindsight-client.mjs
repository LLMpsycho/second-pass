// The HTTP boundary to Hindsight. Every request is bounded in time and size, no redirect is
// followed, and every response shape is checked here once. An error names the route and the
// status or failure class, never the URL, a header, or the response body.
import { BrainError, denied, unavailable } from "./brain-error.mjs";

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const OPERATION_STATUSES = ["pending", "processing", "completed", "failed", "cancelled", "not_found"];
const NO_OPERATION = "00000000-0000-8000-8000-000000000000";
const FAILURES = {
  timeout: "the server did not answer in time",
  network: "the server could not be reached",
  aborted: "the request was cancelled",
};

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isDocument = (value) =>
  isObject(value) && typeof value.id === "string" && typeof value.bank_id === "string" && typeof value.created_at === "string" &&
  Array.isArray(value.tags) && value.tags.every((tag) => typeof tag === "string") &&
  (value.document_metadata === undefined || value.document_metadata === null || isObject(value.document_metadata));

// One wording for a cancellation, whether it stops a request or the wait between two requests.
export const cancelled = (label) => unavailable(`Hindsight ${label}: ${FAILURES.aborted}.`);

// The server's search also matches document IDs. Only a match in the text counts as a text match.
export const matchedText = (item) => !Array.isArray(item.matched_fields) || item.matched_fields.some((field) => field !== "id");

async function readBounded(label, response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw unavailable(`Hindsight ${label}: the response is larger than 8 MiB.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createClient(connection, { fetch = globalThis.fetch, signal, timeoutMs = 10000 } = {}) {
  const base = `${connection.apiUrl}/v1/default/banks/${encodeURIComponent(connection.bankId)}`;
  const unexpected = (label) => unavailable(`Hindsight ${label}: unexpected response.`);

  // Resolves to the status and body text, or to { lost } when no response arrived. Only a retain
  // treats a lost response as a state of its own: the server may have applied it.
  async function exchange(label, path, body) {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(`${base}${path}`, {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          accept: "application/json",
          "user-agent": "pstack-brain",
          ...(connection.token ? { authorization: `Bearer ${connection.token}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, redirected: response.type === "opaqueredirect", text: await readBounded(label, response) };
    } catch (error) {
      if (error instanceof BrainError) throw error;
      if (signal?.aborted) throw cancelled(label);
      return { lost: timeout.aborted ? "timeout" : "network" };
    }
  }

  // The parsed JSON object of a 2xx reply. A 404 is returned as null for the caller to interpret.
  function accept(label, reply) {
    if (reply.lost) throw unavailable(`Hindsight ${label}: ${FAILURES[reply.lost]}.`);
    if (reply.redirected || (reply.status >= 300 && reply.status < 400)) {
      throw unavailable(`Hindsight ${label}: the server answered with a redirect, and Brain follows none. Set apiUrl to the final address.`);
    }
    if (reply.status === 401 || reply.status === 403) {
      throw denied(`Hindsight ${label}: HTTP ${reply.status}. The server refused the configured credential.`);
    }
    if (reply.status === 404) return null;
    if (reply.status < 200 || reply.status >= 300) throw unavailable(`Hindsight ${label}: HTTP ${reply.status}.`);
    try {
      const value = JSON.parse(reply.text);
      if (isObject(value)) return value;
    } catch {
      // Reported below, without the body.
    }
    throw unexpected(label);
  }

  function found(label, reply) {
    const body = accept(label, reply);
    if (body === null) throw unavailable(`Hindsight ${label}: HTTP 404. Check the apiUrl setting.`);
    return body;
  }

  function summary(message) {
    if (typeof message !== "string" || message.trim() === "") return undefined;
    const line = message.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200);
    return connection.token ? line.replaceAll(connection.token, "[redacted]") : line;
  }

  const client = {
    async retain({ id, text, tags, metadata, context, operationId }) {
      const reply = await exchange("retain", "/memories", {
        items: [{ content: text, document_id: id, tags, metadata, context }],
        async: true,
        operation_id: operationId,
      });
      if (reply.lost) return "lost";
      if (found("retain", reply).operation_id !== operationId) throw unexpected("retain");
      return "acknowledged";
    },

    async operation(operationId) {
      const body = found("operation", await exchange("operation", `/operations/${operationId}`));
      if (!OPERATION_STATUSES.includes(body.status)) throw unexpected("operation");
      return { status: body.status, error: summary(body.error_message) };
    },

    async document(id) {
      const body = accept("document", await exchange("document", `/documents/${encodeURIComponent(id)}`));
      if (body === null) return null;
      if (!isDocument(body) || (typeof body.original_text !== "string" && body.original_text !== null)) throw unexpected("document");
      return body;
    },

    async documents({ tags, cutoff, q, limit, offset }) {
      const query = new URLSearchParams([
        ...tags.map((tag) => ["tags", tag]),
        ["tags_match", "all_strict"],
        ["time_field", "created_at"],
        ...(cutoff === undefined ? [] : [["end_date", cutoff]]),
        ...(q === undefined ? [] : [["q", q]]),
        ["limit", String(limit)],
        ["offset", String(offset)],
      ]);
      const body = accept("documents", await exchange("documents", `/documents?${query}`));
      if (body === null) {
        // A bank exists only after its first retain, and until then its listing answers 404. The
        // operations route answers for any bank, which tells an empty bank from a wrong address.
        await client.operation(NO_OPERATION);
        return { items: [], total: 0, limit, offset, estimate: false };
      }
      if (!Array.isArray(body.items) || !body.items.every(isDocument) || !Number.isInteger(body.total) || body.total < 0) {
        throw unexpected("documents");
      }
      return { items: body.items, total: body.total, limit, offset, estimate: body.total_is_estimate === true };
    },
  };
  return client;
}
