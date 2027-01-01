// An in-process stand-in for the four Hindsight routes Brainmaxxing uses. Its semantics were
// probed on hindsight-api 1.1.0 and 1.3.1: a retain is asynchronous and replays by operation ID,
// an operation ID is global to the server, a bank exists only after its first retain, and a
// strict tag listing orders by creation time with an exclusive end date.
// One simplification: here a document appears when its operation completes. On both real
// versions a document was readable while its operation was still pending. The `operations`
// switch and setOperationStatus() arrange that state and every other one.
// It imports nothing from bun:test, so a Node script can start it too.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTE = /^\/v1\/default\/banks\/([^/]+)\/(memories|documents|operations)(?:\/([^/]+))?$/;

export async function startFixture() {
  const banks = new Map();
  const operationOwners = new Map();
  const requests = [];
  const switches = {
    // What an accepted retain does. "complete": the operation completes and stores its document.
    // "pending": it waits for release(). "fail": it ends as failed and stores nothing.
    // "hollow": it reports completed at once, and its document appears only at release().
    // "fail-stored": it ends as failed although its document is stored.
    operations: "complete",
    // The error_message of an operation that ends as failed.
    failure: "fixture: the retain failed",
    // Apply the retain, then destroy the socket before the acknowledgement is written.
    loseAcknowledgement: false,
    // Answer every request with this HTTP status. The body repeats the Authorization header,
    // so a client that prints a response body leaks the token.
    status: undefined,
    // Answer every request with a 307 to the same path on this base URL.
    redirect: undefined,
    // Report total_is_estimate: true on every listing.
    estimate: false,
    // Report original_text: null, as a bank that does not store document text does.
    nullText: false,
  };
  let lastCreated = 0;

  const fixture = {
    url: "",
    requests,
    switches,
    // Runs before each listing is served, with { bank, offset, query }. It may change the stored
    // documents (seed, remove). It may return "drop" to destroy the socket instead of answering,
    // or { items, total } to replace either field of the answer.
    onList: undefined,
    // Runs before every request is routed, with { method, path }. It may return "drop". It may
    // also return a promise, and the request then waits for it: a test can let another save run
    // between two requests of the save that it examines.
    onRequest: undefined,
    seed(bankId, { id, text, tags, metadata = null, createdAt }) {
      return store(bank(bankId), { id, text, tags, metadata, createdAt });
    },
    remove(bankId, id) {
      return banks.get(bankId)?.documents.delete(id) ?? false;
    },
    document(bankId, id) {
      const found = banks.get(bankId)?.documents.get(id);
      return found ? view(bankId, found, true) : undefined;
    },
    documents(bankId) {
      return [...(banks.get(bankId)?.documents.values() ?? [])].map((entry) => view(bankId, entry, true));
    },
    operations(bankId) {
      return [...(banks.get(bankId)?.operations.values() ?? [])].map(({ id, status }) => ({ id, status }));
    },
    // A server may prune finished operations. Their documents stay.
    forgetOperations(bankId) {
      banks.get(bankId)?.operations.clear();
    },
    // Puts an operation into any status. Its document stays as it is.
    setOperationStatus(bankId, id, status) {
      const operation = banks.get(bankId)?.operations.get(id);
      if (!operation) throw new Error(`The fixture has no operation ${id}.`);
      operation.status = status;
    },
    count(method, pattern = /./) {
      return requests.filter((request) => request.method === method && pattern.test(request.path)).length;
    },
    release() {
      for (const entry of banks.values()) {
        for (const operation of entry.operations.values()) {
          if (operation.status === "pending" || (operation.status === "completed" && !operation.stored)) complete(entry, operation);
        }
      }
    },
    async waitFor(predicate, timeoutMs = 10000) {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error("The fixture did not reach the expected state in time.");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };

  function bank(bankId) {
    if (!banks.has(bankId)) banks.set(bankId, { documents: new Map(), operations: new Map() });
    return banks.get(bankId);
  }

  // created_at keeps microseconds, as the server's does, and never changes when a document is replaced.
  function store(entry, { id, text, tags, metadata, createdAt }) {
    const previous = entry.documents.get(id);
    lastCreated = Math.max(lastCreated + 1, Date.now());
    const createdMicros = previous?.createdMicros ?? (createdAt === undefined ? lastCreated : Date.parse(createdAt)) * 1000 + 45;
    const document = { id, text, tags: [...tags].sort(), metadata, createdMicros, updatedMicros: lastCreated * 1000 + 45 };
    entry.documents.set(id, document);
    return document;
  }

  function complete(entry, operation) {
    const { document_id: id, content, tags = [], metadata = null } = operation.item;
    store(entry, { id, text: content, tags, metadata });
    Object.assign(operation, { status: "completed", stored: true });
  }

  function timestamp(micros) {
    const iso = new Date(Math.floor(micros / 1000)).toISOString();
    return `${iso.slice(0, -1)}${String(micros % 1000).padStart(3, "0")}+00:00`;
  }

  function view(bankId, document, full, matched = []) {
    const shared = {
      id: document.id,
      bank_id: bankId,
      content_hash: createHash("sha256").update(document.text).digest("hex"),
      created_at: timestamp(document.createdMicros),
      updated_at: timestamp(document.updatedMicros),
      tags: document.tags,
      document_metadata: document.metadata,
    };
    if (full) return { ...shared, original_text: switches.nullText ? null : document.text };
    return { ...shared, text_length: document.text.length, matched_fields: matched };
  }

  function retain(bankId, body) {
    const item = body?.items?.[0];
    const stringMetadata = Object.values(item?.metadata ?? {}).every((value) => typeof value === "string");
    if (body?.async !== true || !OPERATION_ID.test(body.operation_id ?? "") || body.items.length !== 1 ||
      typeof item.content !== "string" || typeof item.document_id !== "string" || !stringMetadata) {
      return { status: 422, body: { detail: "fixture: unsupported retain body" } };
    }
    // An operation ID is global to the server: another bank cannot reuse it.
    const owner = operationOwners.get(body.operation_id) ?? bankId;
    if (owner !== bankId) return { status: 409, body: { detail: `operation_id ${body.operation_id} is already in use` } };
    operationOwners.set(body.operation_id, bankId);
    const entry = bank(bankId);
    // A replay returns the first operation. The payload is not compared, as on the real server.
    if (!entry.operations.has(body.operation_id)) {
      const operation = { id: body.operation_id, item, status: "pending", error: null, stored: false };
      entry.operations.set(operation.id, operation);
      const mode = switches.operations;
      if (mode === "complete" || mode === "fail-stored") complete(entry, operation);
      if (mode === "hollow") operation.status = "completed";
      if (mode === "fail" || mode === "fail-stored") Object.assign(operation, { status: "failed", error: switches.failure });
    }
    if (switches.loseAcknowledgement) return "drop";
    return { status: 200, body: { success: true, bank_id: bankId, items_count: 1, async: true, operation_id: body.operation_id } };
  }

  function operation(bankId, id) {
    if (!OPERATION_ID.test(id)) return { status: 400, body: { detail: `Invalid operation_id format: ${id}` } };
    const found = banks.get(bankId)?.operations.get(id);
    return { status: 200, body: { operation_id: id, status: found?.status ?? "not_found", error_message: found?.error ?? null } };
  }

  function list(bankId, query) {
    const offset = Number(query.get("offset") ?? 0);
    const fault = fixture.onList?.({ bank: bankId, offset, query });
    if (fault === "drop") return "drop";
    const entry = banks.get(bankId);
    if (!entry) return { status: 404, body: { detail: `Bank '${bankId}' not found` } };
    if (query.get("tags_match") !== "all_strict" || query.get("time_field") !== "created_at") {
      return { status: 400, body: { detail: "fixture: only tags_match=all_strict with time_field=created_at is supported" } };
    }
    const tags = query.getAll("tags");
    let rows = [...entry.documents.values()].filter((document) => tags.every((tag) => document.tags.includes(tag)));
    if (query.has("end_date")) {
      const end = Date.parse(query.get("end_date"));
      if (Number.isNaN(end)) return { status: 400, body: { detail: "Invalid end_date" } };
      rows = rows.filter((document) => document.createdMicros < end * 1000);
    }
    rows.sort((a, b) => b.createdMicros - a.createdMicros || (a.id < b.id ? -1 : 1));
    const needle = query.get("q")?.toLowerCase();
    let matches = rows.map((document) => ({ document, matched: [] }));
    if (needle) {
      matches = matches
        .map(({ document }) => ({
          document,
          matched: [
            ...(document.id.toLowerCase().includes(needle) ? ["id"] : []),
            ...(document.text.toLowerCase().includes(needle) ? ["original_text"] : []),
          ],
        }))
        .filter(({ matched }) => matched.length);
    }
    const limit = Math.min(Number(query.get("limit") ?? 100), 1000);
    return {
      status: 200,
      body: {
        items: matches.slice(offset, offset + limit).map(({ document, matched }) => view(bankId, document, false, matched)),
        total: matches.length,
        limit,
        offset,
        total_is_estimate: switches.estimate,
        ...fault,
      },
    };
  }

  function route(method, url, body, headers) {
    if (switches.redirect) return { status: 307, headers: { location: `${switches.redirect}${url.pathname}${url.search}` }, body: {} };
    if (switches.status) return { status: switches.status, body: { detail: `fixture: rejected ${headers.authorization ?? "no credentials"}` } };
    const match = ROUTE.exec(url.pathname);
    if (!match) return { status: 404, body: { detail: "Not Found" } };
    const bankId = decodeURIComponent(match[1]);
    const id = match[3] === undefined ? undefined : decodeURIComponent(match[3]);
    if (method === "POST" && match[2] === "memories" && id === undefined) return retain(bankId, body);
    if (method === "GET" && match[2] === "operations" && id !== undefined) return operation(bankId, id);
    if (method === "GET" && match[2] === "documents" && id === undefined) return list(bankId, url.searchParams);
    if (method === "GET" && match[2] === "documents") {
      const found = fixture.document(bankId, id);
      return found ? { status: 200, body: found } : { status: 404, body: { detail: "Document not found" } };
    }
    return { status: 405, body: { detail: "Method Not Allowed" } };
  }

  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", async () => {
      requests.push({ method: request.method, path: request.url, headers: request.headers });
      let body;
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
      } catch {
        body = undefined;
      }
      const url = new URL(request.url, fixture.url);
      const verdict = await fixture.onRequest?.({ method: request.method, path: url.pathname });
      const result = verdict === "drop" ? "drop" : route(request.method, url, body, request.headers);
      if (result === "drop") return request.socket.destroy();
      response.writeHead(result.status, { "content-type": "application/json", ...result.headers });
      response.end(JSON.stringify(result.body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fixture.url = `http://127.0.0.1:${server.address().port}`;
  return fixture;
}
