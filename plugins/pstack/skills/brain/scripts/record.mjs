// The record domain, with no I/O: identifiers, the canonical immutable payload, verification of
// a stored document, lineage, and the derived operation ID.
import { createHash } from "node:crypto";
import { conflict, invalid, unavailable } from "./brain-error.mjs";

export const KINDS = Object.freeze(["note", "decision", "principle", "plan"]);
export const SCHEMA = "pstack.brain.v1";
export const MAX_TEXT_BYTES = 200_000;

const TOPIC = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RECORD_ID = /^pstack\.brain\.v1\.([0-9a-f]{24})\.([a-z]+)\.([a-z0-9-]+)\.([0-9a-f]{32})$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const isLine = (value, max) =>
  typeof value === "string" && value.trim() !== "" && !CONTROL.test(value) && [...value].length <= max;

export const topicKey = ({ kind, topic }) => `${kind}.${topic}`;

export function parseRecordId(id) {
  const match = typeof id === "string" ? RECORD_ID.exec(id) : null;
  if (!match || !KINDS.includes(match[2]) || match[3].length > 64 || !TOPIC.test(match[3])) return undefined;
  return { repoDigest: match[1], kind: match[2], topic: match[3], revisionKey: match[4] };
}

// A plan always names the branch and the commit it was written on. Each of the two may be null,
// as in a checkout without a commit. A record of another kind may have no provenance at all.
function provenanceProblem(kind, provenance) {
  if (provenance === null) return kind === "plan" ? "a plan must have provenance, a branch and a commit" : undefined;
  const { branch, revision } = provenance ?? {};
  const valid = typeof provenance === "object" && Object.keys(provenance).length === 2 &&
    (branch === null || isLine(branch, 255)) && (revision === null || (typeof revision === "string" && COMMIT.test(revision)));
  return valid ? undefined : "provenance must be null or a branch and a commit";
}

// The first reason the fields that every revision carries are out of bounds, or undefined. A new
// revision and a stored document pass through this same check.
function payloadProblem(repoDigest, { kind, topic, title, textSha256, sources, provenance, supersedes }) {
  if (!KINDS.includes(kind)) return `kind must be one of: ${KINDS.join(", ")}`;
  if (typeof topic !== "string" || topic.length > 64 || !TOPIC.test(topic)) {
    return "topic must be lower-case words joined by hyphens, such as release-gate, 64 characters at most";
  }
  if (!isLine(title, 200)) return "title must be one line of 1 to 200 characters";
  if (typeof textSha256 !== "string" || !SHA256.test(textSha256)) return "the text hash must be a SHA-256 digest";
  if (!Array.isArray(sources) || sources.length > 20 || !sources.every((source) => isLine(source, 300))) {
    return "sources must be at most 20 pointers, each one line of 1 to 300 characters";
  }
  if (!Array.isArray(supersedes) || supersedes.length > 16) return "supersedes must name at most 16 records";
  for (const id of supersedes) {
    const parent = parseRecordId(id);
    if (!parent || parent.repoDigest !== repoDigest || parent.kind !== kind || parent.topic !== topic) {
      return "each superseded ID must name a record of the same project, kind and topic";
    }
  }
  return provenanceProblem(kind, provenance);
}

function textProblem(text) {
  if (typeof text !== "string" || !text.isWellFormed()) return "text must be well-formed Unicode";
  if (text.includes("\u0000")) return "text must not hold a NUL character";
  if (text.trim() === "") return "text must not be empty";
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) return `text must be at most ${MAX_TEXT_BYTES} bytes of UTF-8`;
  return undefined;
}

// The ID commits to what the user approved and supplied: the repository, the kind, the topic, the
// title, the text, the sources and the superseded records. A restarted process derives the same
// ID from the same input, and that ID is the only handle it has on a save whose acknowledgement
// was lost. So nothing that can change between two runs enters it: no clock value, and no
// provenance. Provenance comes from the live Git state. With it in the ID, the same approved text
// got another ID and another operation as soon as the branch or the commit moved.
function recordId(scope, { kind, topic, title, textSha256, sources, supersedes }) {
  const canonical = JSON.stringify({ schema: SCHEMA, repo: scope.repo, kind, topic, title, textSha256, sources, supersedes });
  return `${SCHEMA}.${scope.repoDigest}.${kind}.${topic}.${sha256(canonical).slice(0, 32)}`;
}

export function buildRevision(scope, { kind, topic, title, text, sources = [], provenance = null, supersedes = [] }) {
  const problem = textProblem(text);
  if (problem) throw invalid(`Invalid record: ${problem}.`);
  const payload = {
    kind, topic, title, sources, provenance,
    textSha256: sha256(text),
    supersedes: Array.isArray(supersedes) ? [...new Set(supersedes)].sort() : supersedes,
  };
  const payloadFault = payloadProblem(scope.repoDigest, payload);
  if (payloadFault) throw invalid(`Invalid record: ${payloadFault}.`);
  return {
    ...payload,
    id: recordId(scope, payload),
    text,
    metadata: {
      schema: SCHEMA,
      category: kind,
      title,
      text_sha256: payload.textSha256,
      sources: JSON.stringify(sources),
      provenance: JSON.stringify(provenance),
      supersedes: JSON.stringify(payload.supersedes),
    },
  };
}

function parseJson(value) {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

// A stored document is a record only when its bank, ID, tags and metadata all agree. The ID ends
// in a hash of the fields that recordId names, and that hash is recomputed here, so an edit of one
// of them is detected. Provenance is outside the ID: it is checked for its shape only.
function verify(scope, bankId, source) {
  const parsed = parseRecordId(source.id);
  if (!parsed || parsed.repoDigest !== scope.repoDigest) return { problem: "its ID is outside the namespace of this project" };
  if (source.bank_id !== bankId) return { problem: "it belongs to another bank" };
  const tags = new Set(source.tags);
  if (tags.size !== scope.tags.length || !scope.tags.every((tag) => tags.has(tag))) {
    return { problem: "its tags are not exactly the three scope tags" };
  }
  const metadata = source.document_metadata ?? {};
  if (metadata.schema !== SCHEMA || metadata.category !== parsed.kind) return { problem: "its schema or category does not match" };
  const payload = {
    kind: parsed.kind,
    topic: parsed.topic,
    title: metadata.title,
    textSha256: metadata.text_sha256,
    sources: parseJson(metadata.sources),
    provenance: parseJson(metadata.provenance),
    supersedes: parseJson(metadata.supersedes),
  };
  if (payloadProblem(scope.repoDigest, payload) || recordId(scope, payload) !== source.id) {
    return { problem: "its metadata does not match its ID" };
  }
  return { record: { id: source.id, ...payload, createdAt: source.created_at } };
}

export function recordFromListItem(scope, bankId, item) {
  return verify(scope, bankId, item).record;
}

export function recordFromDocument(scope, bankId, id, document) {
  const { record, problem } = document.id === id ? verify(scope, bankId, document) : { problem: "the server returned another document" };
  if (problem) throw conflict(`The document stored at ${id} is not a verified record: ${problem}.`);
  if (document.original_text === null) {
    throw unavailable("The Hindsight bank does not store document text, so a record cannot be read back.");
  }
  if (sha256(document.original_text) !== record.textSha256) {
    throw conflict(`The document stored at ${id} is not a verified record: its text does not match its recorded hash.`);
  }
  return { ...record, text: document.original_text };
}

// `unverifiable` holds the topic keys of documents that sit in this project's namespace and failed
// verification. Such a topic cannot prove which revision is current.
export function lineage(records, unverifiable = new Set()) {
  const groups = new Map();
  for (const record of records) {
    const name = topicKey(record);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(record);
  }
  const topics = [...groups.entries()].map(([name, revisions]) => {
    const present = new Set(revisions.map((record) => record.id));
    const superseded = new Set(revisions.flatMap((record) => record.supersedes));
    const verified = !unverifiable.has(name) && [...superseded].every((id) => present.has(id));
    return {
      kind: revisions[0].kind,
      topic: revisions[0].topic,
      lineage: verified ? "verified" : "incomplete",
      revisions: revisions.length,
      heads: revisions
        .filter((record) => !superseded.has(record.id))
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1)),
    };
  });
  return topics.sort((a, b) => (topicKey(a) < topicKey(b) ? -1 : 1));
}

// A version 8 UUID, so a restart can recompute the operation ID of an attempt it never saw
// acknowledged. Hindsight keeps operation IDs unique across all banks of a server and answers 409
// to a reuse from another bank, so the bank is part of the derivation.
export function operationId(bankId, recordId, attempt) {
  const bytes = createHash("sha256").update(`${SCHEMA}.operation\n${bankId}\n${recordId}\n${attempt}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
