// The use cases of the brain store: status, list, get and save. Each takes one context
// { directory, readEnv, home, fetch, signal, remote, approved } plus its own input, and throws BrainError.
// `readEnv(name)` returns one environment variable. No module here takes the whole environment.
import { setTimeout as sleep } from "node:timers/promises";
import { BrainError, conflict, denied, disabled, invalid, unavailable } from "./brain-error.mjs";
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

// Everything that decides whether Brain runs here, without a network request. Without an
// operator's choice, Brain is on only where it can work. So a missing or refused Hindsight
// configuration then means off, and is an error only for an operator who chose Brain here.
export function resolveAccess(context) {
  const scope = resolveScope(context);
  try {
    return { scope, connection: resolveConnection({ readEnv: context.readEnv, home: context.home, checkoutRoot: scope.root, worktree: scope.worktree }) };
  } catch (error) {
    if (scope.enabledBy === "default" && error instanceof BrainError) throw disabled(`Brain is off here. ${error.message}`);
    throw error;
  }
}

function open(context) {
  if (context.remote) throw denied("Brain does not run in a remote workspace, because its checkout cannot be verified.");
  const { scope, connection } = resolveAccess(context);
  // A front end that asked for a permission passes `approved`, the repository and the checkout
  // root that the request named. The wait for the answer can be long. A checkout that leads to
  // another repository by now gets no connection: the permission was not given for it.
  const { approved } = context;
  if (approved && (approved.repo !== scope.repo || approved.root !== scope.root)) {
    throw denied("The repository of this checkout changed after the permission was given. Nothing was read or written.");
  }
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
    enabledBy: scope.enabledBy,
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
// the state of the revision when its exact document can be read back, and when it cannot. Only a
// dead attempt allows the next one: the operation ended in failure, and nothing was stored.
const ATTEMPT_STATES = {
  pending: ["running", "running"],
  processing: ["running", "running"],
  completed: ["landed", "unconfirmed"],
  failed: ["landed", "dead"],
  cancelled: ["landed", "dead"],
  // The server knows no operation: a stored record whose operations it no longer keeps, or a
  // revision that was never sent.
  not_found: ["landed", "unsent"],
};
const stateOf = (status, present) => ATTEMPT_STATES[status][present ? 0 : 1];
// A run may send only in these two states: nothing is stored, and no operation can still store.
const allowsSend = (state) => state === "unsent" || state === "dead";

// The state of a revision before a save sends anything. `last` is the last attempt whose
// operation the server knows, and 0 when it knows none. The document is read after the statuses
// and in every state: a revision that lands between the two reads is seen, and `readBack` throws
// `conflict` for other data at the ID whatever the operation says. `record` is what it read.
async function reconcile(client, operationOf, readBack) {
  let last = 0;
  let status = "not_found";
  // Moves `last` forward to the last attempt that the server knows.
  const scan = async () => {
    for (let attempt = last + 1; attempt <= MAX_ATTEMPT; attempt++) {
      const next = await client.operation(operationOf(attempt));
      if (next === "not_found") return;
      last = attempt;
      status = next;
    }
  };
  await scan();
  const record = await readBack();
  const present = record !== undefined;
  // The statuses and the document are read at two moments. Where the statuses allow a send,
  // another process can send the same save between the two, and a server shows its document
  // while its operation is still pending. A document found there is thus a conclusion about
  // history, and one more scan confirms it: an operation that exists now decides, with the
  // document that was read. Only when that scan finds none did no running operation store it.
  if (present && allowsSend(stateOf(status, false))) await scan();
  return { last, state: stateOf(status, present), record };
}

// Waits for the attempt that this save sent. `observe` gives its state, and the record when the
// document is there.
async function poll(observe, { signal, budgetMs }) {
  const deadline = Date.now() + budgetMs;
  for (let delay = 250; ; delay = Math.min(delay * 2, 2000)) {
    const seen = await observe();
    if (seen.state === "landed" || seen.state === "dead" || Date.now() + delay > deadline) return seen;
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
  const operationOf = (number) => operationId(connection.bankId, revision.id, number);
  // An answer names the attempt that decided it. It names none when the server knows no operation.
  const named = (number) => ({ id: revision.id, ...(number > 0 ? { operationId: operationOf(number), attempt: number } : {}) });
  const pending = (number, message) => ({ status: "pending", ...named(number), message });
  const waiting = (number) => pending(number, "Hindsight has not confirmed the save yet. Run the same command again to learn the result.");
  // The save result for each state. `replay` is true when this run sent nothing, and `record`
  // is the stored revision.
  const result = {
    landed: (number, replay, record) => {
      // A record never changes, and the first save decided what provenance it holds. A call that
      // asks for a branch and a commit cannot be told `stored` for a record that has none. The
      // other direction is no refusal: the answer shows the provenance that the record keeps.
      if (revision.provenance !== null && record.provenance === null) {
        throw conflict(`The record ${revision.id} is already stored without a branch and a commit, and a record never changes. To attach them, save a correction that supersedes this record. Nothing was saved.`);
      }
      return {
        status: "stored", ...named(number), ...(replay ? { alreadyStored: true } : {}), provenance: record.provenance,
        message: replay ? "This revision was already stored." : "The revision is stored, and its exact text was read back.",
      };
    },
    running: waiting,
    unsent: waiting,
    unconfirmed: (number) => pending(
      number, "Hindsight reports the operation as completed, but the exact revision cannot be read back. Run the same command again to learn the result.",
    ),
    dead: (number) => (number < MAX_ATTEMPT
      ? {
        status: "failed", ...named(number), nextAttempt: number + 1,
        message: `Hindsight did not store the revision. Save again with attempt ${number + 1}.`,
      }
      : {
        status: "failed", ...named(number),
        message: `Hindsight did not store the revision, and the attempt limit of ${MAX_ATTEMPT} is reached. Nothing was stored.`,
      }),
  };
  // The stored revision, or undefined when no document is at its ID. Throws `conflict` when the
  // document holds other data.
  const exact = (document) => (document === null ? undefined : recordFromDocument(scope, connection.bankId, revision.id, document));
  const readBack = async () => exact(await client.document(revision.id));

  // The state of the revision decides, and the attempt number of the caller only says whether
  // this run may send. So the answer is the same for every attempt number, and an exact revision
  // that is already stored is accepted before any stale-parent check: a retry after a restart
  // succeeds even when a later correction has replaced its parent.
  const { last, state, record } = await reconcile(client, operationOf, readBack);
  if (!allowsSend(state)) return result[state](last, true, record);
  if (attempt !== last + 1) {
    if (state === "dead" && attempt <= last) return result.dead(last);
    throw conflict(`Attempt ${attempt} is allowed only after attempt ${attempt - 1} has failed. Run the save again with attempt ${last + 1}.`);
  }

  // What a send carries. A run reaches this line only when the server knows no operation for the
  // revision, or the last one is dead. So no earlier payload of this revision is stored. The ID,
  // the text and every approved field are the same on every send. Only the provenance is read at
  // send time, so a resend after the branch or the commit moved records the later state. A caller
  // cannot supply the provenance of an earlier send: it could then assert any branch and commit.
  await checkLineage(session, revision);
  const sent = await client.retain({
    id: revision.id,
    text: revision.text,
    tags: scope.tags,
    metadata: revision.metadata,
    context: `pstack brain ${revision.kind}`,
    operationId: operationOf(attempt),
  });
  // The server may have applied a retain whose acknowledgement was lost. The same command derives
  // the same IDs, so the rerun finds out.
  if (sent === "lost") return waiting(attempt);
  // One step of the wait. The retain is acknowledged by now, so a step that cannot read the
  // status or the document learns nothing and counts as running: `unavailable` would say that
  // nothing happened. What the document holds is still judged, outside this catch.
  const observe = async () => {
    let status;
    let document;
    try {
      status = await client.operation(operationOf(attempt));
      document = await client.document(revision.id);
    } catch (error) {
      if (error.code !== "unavailable") throw error;
      return { state: "running" };
    }
    const stored = exact(document);
    return { state: stateOf(status, stored !== undefined), record: stored };
  };
  const settled = await poll(observe, { signal: context.signal, budgetMs: context.pollBudgetMs ?? POLL_BUDGET_MS });
  return result[settled.state](attempt, false, settled.record);
}
