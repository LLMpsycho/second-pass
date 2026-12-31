// The use cases of the brain store: status, list, get and save. Each takes one context
// { directory, readEnv, home, fetch, signal, remote, approved } plus its own input, and throws BrainError.
// `readEnv(name)` returns one environment variable. No module here takes the whole environment.
import { setTimeout as sleep } from "node:timers/promises";
import { conflict, denied, invalid, unavailable } from "./brain-error.mjs";
import { cancelled, createClient, matchedText } from "./hindsight-client.mjs";
import { resolveConnection } from "./hindsight-config.mjs";
import {
  KINDS, buildRevision, lineage, operationId, parseRecordId, recordFromDocument, recordFromListItem, topicKey,
} from "./record.mjs";
import { readProvenance, resolveScope } from "./repo-scope.mjs";

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_ATTEMPT = 20;
const POLL_BUDGET_MS = 20_000;

function open(context) {
  if (context.remote) throw denied("Brain does not run in a remote workspace, because its checkout cannot be verified.");
  const scope = resolveScope(context);
  // A front end that asked for a permission passes `approved`, the repository and the checkout
  // root that the request named. The wait for the answer can be long. A checkout that leads to
  // another repository by now gets no connection: the permission was not given for it.
  const { approved } = context;
  if (approved && (approved.repo !== scope.repo || approved.root !== scope.root)) {
    throw denied("The repository of this checkout changed after the permission was given. Nothing was read or written.");
  }
  const connection = resolveConnection({ readEnv: context.readEnv, home: context.home, checkoutRoot: scope.root, worktree: scope.worktree });
  return { scope, connection, client: createClient(connection, { fetch: context.fetch, signal: context.signal }) };
}

// Reads every document that carries the three scope tags. The cutoff comes from the server's own
// clock: client clock skew cannot hide a record, and a document created later cannot shift a page.
async function traverse({ scope, connection, client }) {
  const walk = { records: [], skipped: 0, unverifiable: new Set(), cutoff: undefined, complete: true, reason: undefined };
  const stop = (reason) => Object.assign(walk, { complete: false, reason });
  const probe = await client.documents({ tags: scope.tags, limit: 1, offset: 0 });
  if (probe.items.length === 0) return probe.total === 0 ? walk : stop("the server reported documents and returned none");
  const newest = Date.parse(probe.items[0].created_at);
  if (Number.isNaN(newest)) throw unavailable("Hindsight documents: unexpected response.");
  walk.cutoff = new Date(Math.floor(newest) + 1).toISOString();

  // A total below the probe's means that a document went away after the probe.
  const pages = await readPages(client, { tags: scope.tags, cutoff: walk.cutoff, atLeast: probe.total }, (item) => {
    const record = recordFromListItem(scope, connection.bankId, item);
    if (record) {
      walk.records.push(record);
      return;
    }
    walk.skipped++;
    const parsed = parseRecordId(item.id);
    if (parsed?.repoDigest === scope.repoDigest) walk.unverifiable.add(topicKey(parsed));
  });
  return pages.complete ? walk : stop(pages.reason);
}

// The one reader of a paged listing. It hands each document to `visit` once. The offset is the
// number of distinct documents received, so no page is skipped, and the listing is complete only
// when that number reaches a total that stayed the same on every page.
async function readPages(client, { tags, cutoff, q, atLeast = 0 }, visit) {
  const stop = (reason) => ({ complete: false, reason });
  const seen = new Set();
  let total;
  for (let page = 0; page < MAX_PAGES; page++) {
    let result;
    try {
      result = await client.documents({ tags, cutoff, q, limit: PAGE_SIZE, offset: seen.size });
    } catch (error) {
      if (error.code !== "unavailable") throw error;
      return stop(`a page could not be read: ${error.message}`);
    }
    if (result.estimate) return stop("the server reported an estimated total");
    if (result.total < atLeast || (total !== undefined && result.total !== total)) {
      return stop("the number of documents changed during the listing");
    }
    total = result.total;
    for (const item of result.items) {
      if (seen.has(item.id)) return stop("a document was listed twice");
      seen.add(item.id);
      visit(item);
    }
    if (seen.size === total) return { complete: true };
    if (result.items.length === 0) return stop("a page was empty before the listing ended");
  }
  return stop(`the listing holds more than ${MAX_PAGES * PAGE_SIZE} documents`);
}

// The IDs whose text the server's search matched, within the same tags and cutoff as the listing.
// A document that matched by its ID alone counts as received, and is not a text match.
async function textMatches({ scope, client }, cutoff, query) {
  const ids = new Set();
  const pages = await readPages(client, { tags: scope.tags, cutoff, q: query }, (item) => {
    if (matchedText(item)) ids.add(item.id);
  });
  return { ids, complete: pages.complete };
}

export async function status(context) {
  let session;
  try {
    session = open(context);
  } catch (error) {
    if (error.code !== "disabled") throw error;
    return { status: "disabled", enabled: false, message: error.message };
  }
  const { scope, connection } = session;
  const walk = await traverse(session);
  return {
    status: "ok",
    enabled: true,
    repo: scope.repo,
    project: scope.project,
    tags: scope.tags,
    bank: connection.bankId,
    writable: connection.writable,
    server: "reachable",
    records: walk.records.length,
    complete: walk.complete,
    ...(walk.complete ? {} : { reason: walk.reason }),
  };
}

export async function list(context, { kind, query } = {}) {
  const session = open(context);
  if (kind !== undefined && !KINDS.includes(kind)) throw invalid(`kind must be one of: ${KINDS.join(", ")}.`);
  if (query !== undefined && (typeof query !== "string" || query.trim() === "" || query.length > 200 || /[\r\n]/.test(query))) {
    throw invalid("query must be one line of 1 to 200 characters.");
  }
  const walk = await traverse(session);
  // Heads come from the whole scoped lineage. The filters apply afterwards, so a search can never
  // present a superseded revision as current.
  let topics = lineage(walk.records, walk.unverifiable).filter((topic) => kind === undefined || topic.kind === kind);
  let search;
  if (query !== undefined) {
    const needle = query.toLowerCase();
    const text = walk.cutoff === undefined ? { ids: new Set(), complete: true } : await textMatches(session, walk.cutoff, query);
    const matches = (head) =>
      text.ids.has(head.id) || [head.title, head.topic, ...head.sources].some((field) => field.toLowerCase().includes(needle));
    // A topic keeps all its heads when one of them matches. One head alone would hide a competing
    // head and make the topic look resolved.
    topics = topics.filter((topic) => topic.heads.some(matches));
    search = { query, textSearchComplete: text.complete };
  }
  return {
    status: "ok",
    complete: walk.complete,
    ...(walk.complete ? {} : { reason: walk.reason }),
    skipped: walk.skipped,
    topics,
    ...(search ? { search } : {}),
  };
}

export async function get(context, { id }) {
  const { scope, connection, client } = open(context);
  if (parseRecordId(id)?.repoDigest !== scope.repoDigest) throw invalid("The ID does not name a record of this project.");
  const document = await client.document(id);
  if (document === null) throw invalid("No record with this ID exists in this project.");
  return { status: "ok", record: recordFromDocument(scope, connection.bankId, id, document) };
}

// The one place where the status of a retain operation becomes a decision. Each status maps to
// the state of the attempt when the exact revision can be read back, and when it cannot. Only a
// dead attempt allows the next one: the operation ended in failure, and nothing was stored.
const ATTEMPT_STATES = {
  pending: ["running", "running"],
  processing: ["running", "running"],
  completed: ["landed", "unconfirmed"],
  failed: ["landed", "dead"],
  cancelled: ["landed", "dead"],
  // A stored record whose operation the server no longer keeps, or an attempt that was never sent.
  not_found: ["landed", "unsent"],
};

// The read-back comes after the status, so a revision that lands between the two is seen.
async function attemptState(status, readBack) {
  const [present, absent] = ATTEMPT_STATES[status];
  if (present === absent) return present;
  return (await readBack()) ? present : absent;
}

async function poll(client, id, readBack, { signal, budgetMs }) {
  const deadline = Date.now() + budgetMs;
  for (let delay = 250; ; delay = Math.min(delay * 2, 2000)) {
    let status;
    try {
      status = await client.operation(id);
    } catch (error) {
      if (error.code !== "unavailable") throw error;
      status = "pending";
    }
    const state = await attemptState(status, readBack);
    if (state === "landed" || state === "dead" || Date.now() + delay > deadline) return state;
    try {
      await sleep(delay, undefined, { signal });
    } catch (error) {
      if (!signal?.aborted) throw error;
      throw cancelled("operation");
    }
  }
}

// A correction names the one current head. A resolution names every competing head. Nothing else
// may be written to a topic that already has a record.
async function checkLineage(session, revision) {
  const walk = await traverse(session);
  if (!walk.complete) {
    throw conflict(`The records of this project could not be listed completely (${walk.reason}), so the current revision cannot be verified. Nothing was saved.`);
  }
  const ownTopic = topicKey(revision);
  const topic = lineage(walk.records, walk.unverifiable).find((entry) => topicKey(entry) === ownTopic);
  if (walk.unverifiable.has(ownTopic) || topic?.lineage === "incomplete") {
    throw conflict("The lineage of this topic cannot be verified: a document in it fails verification or names a missing parent. Nothing was saved.");
  }
  const heads = (topic?.heads ?? []).map((head) => head.id).sort();
  if (heads.join("\n") !== revision.supersedes.join("\n")) {
    throw conflict(heads.length === 0
      ? "This topic has no record yet, so a new revision cannot supersede anything. Nothing was saved."
      : `A new revision of this topic must supersede exactly its current ${heads.length === 1 ? "head" : "heads"}: ${heads.join(", ")}. Nothing was saved.`);
  }
  for (const parent of revision.supersedes) {
    const document = await session.client.document(parent);
    if (document === null) throw conflict(`The superseded record ${parent} no longer exists. Nothing was saved.`);
    recordFromDocument(session.scope, session.connection.bankId, parent, document);
  }
}

export async function save(context, { kind, topic, title, text, sources = [], supersedes = [], attempt = 1, provenance = false }) {
  const session = open(context);
  const { scope, connection, client } = session;
  if (!connection.writable) throw denied("The Hindsight setting writeTools is false, so Brain cannot save.");
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_ATTEMPT) {
    throw invalid(`attempt must be a whole number from 1 to ${MAX_ATTEMPT}.`);
  }
  const revision = buildRevision(scope, {
    kind, topic, title, text, sources, supersedes,
    provenance: provenance || kind === "plan" ? readProvenance(context) : null,
  });
  const write = { id: revision.id, operationId: operationId(connection.bankId, revision.id, attempt), attempt };
  const pending = (message) => ({ status: "pending", ...write, message });
  const waiting = () => pending("Hindsight has not confirmed the save yet. Run the same command again to learn the result.");
  // The save result for each state of this attempt. `replay` is true when this run sent nothing.
  const result = {
    landed: (replay) => ({
      status: "stored", ...write, ...(replay ? { alreadyStored: true } : {}),
      message: replay ? "This revision was already stored." : "The revision is stored, and its exact text was read back.",
    }),
    running: waiting,
    unsent: waiting,
    unconfirmed: () => pending(
      "Hindsight reports the operation as completed, but the exact revision cannot be read back. Run the same command again to learn the result.",
    ),
    dead: () => (attempt < MAX_ATTEMPT
      ? {
        status: "failed", ...write, nextAttempt: attempt + 1,
        message: `Hindsight did not store the revision. Save again with attempt ${attempt + 1}.`,
      }
      : {
        status: "failed", ...write,
        message: `Hindsight did not store the revision, and the attempt limit of ${MAX_ATTEMPT} is reached. Nothing was stored.`,
      }),
  };
  // Undefined when the revision is absent. Throws `conflict` when other data sits at its ID.
  const readBack = async () => {
    const document = await client.document(revision.id);
    return document === null ? undefined : recordFromDocument(scope, connection.bankId, revision.id, document);
  };
  const stateOf = async (id) => attemptState(await client.operation(id), readBack);

  // The state of this attempt decides first, so an exact revision that is already stored is
  // accepted before any stale-parent check. A retry after a restart then succeeds even when a
  // later correction has replaced its parent.
  const current = await stateOf(write.operationId);
  if (current !== "unsent") return result[current](true);
  if (attempt > 1) {
    const previous = await stateOf(operationId(connection.bankId, revision.id, attempt - 1));
    if (previous === "landed") return result.landed(true);
    if (previous !== "dead") {
      throw conflict(`Attempt ${attempt} is allowed only after attempt ${attempt - 1} has failed. Run the save again with attempt ${attempt - 1}.`);
    }
  }

  await checkLineage(session, revision);
  const sent = await client.retain({
    id: revision.id,
    text: revision.text,
    tags: scope.tags,
    metadata: revision.metadata,
    context: `pstack brain ${revision.kind}`,
    operationId: write.operationId,
  });
  // The server may have applied a retain whose acknowledgement was lost. The same command derives
  // the same IDs, so the rerun finds out.
  if (sent === "lost") return waiting();
  const settled = await poll(client, write.operationId, readBack, { signal: context.signal, budgetMs: context.pollBudgetMs ?? POLL_BUDGET_MS });
  return result[settled](false);
}
