// Bounded pagination: a listing and a text search are complete only when the server returned
// every document, as a user of the brain CLI sees them.
import { expect, test } from "bun:test";
import { saveArgs, seedRecord } from "./brain-harness.mjs";
import { outcome, setup, stored } from "./brain-setup.mjs";

async function seeded(count) {
  const context = await setup();
  const start = Date.parse("2026-03-01T00:00:00Z");
  const ids = [];
  for (let index = 0; index < count; index++) {
    ids.push(await seedRecord(context.fixture, context.workspace, context.root,
      { topic: `topic-${String(index).padStart(3, "0")}`, title: `Topic ${index}`, text: `Body ${index}.` },
      { createdAt: new Date(start + index).toISOString() }));
  }
  return { ...context, ids };
}

test("230 records list completely across pages, and a record created meanwhile does not disturb them", async () => {
  const { fixture, workspace, brain, ids } = await seeded(230);
  let created = 0;
  fixture.onList = ({ offset }) => {
    if (offset !== 100) return;
    created++;
    fixture.seed(workspace.bankId, { id: `created-meanwhile-${created}`, text: "New.", tags: fixture.document(workspace.bankId, ids[0]).tags });
  };
  const listing = (await brain(["list"])).json;
  expect(created).toBe(1);
  expect(listing).toMatchObject({ status: "ok", complete: true, skipped: 0 });
  expect(listing.topics).toHaveLength(230);
  expect(listing.topics.map((topic) => topic.heads[0].id).sort()).toEqual([...ids].sort());
  expect(fixture.count("GET", /offset=200/)).toBe(1);

  fixture.onList = undefined;
  expect((await brain(["status"])).json).toMatchObject({ records: 230, complete: true });
  const newest = ids.at(-1);
  const correction = await stored(brain, { topic: "topic-229", title: "Topic 229", supersedes: [newest] }, "Body 229, corrected.");
  expect(correction.id).not.toBe(newest);
}, 60_000);

test("an interrupted traversal is reported as incomplete and refuses a correction", async () => {
  const { fixture, bankId, brain, ids } = await seeded(230);
  const correct = () => brain(saveArgs({ topic: "topic-229", title: "Topic 229", supersedes: [ids.at(-1)] }), { input: "Corrected." });
  let removed = 0;
  const interruptions = [
    ["a document deleted between pages", () => {
      fixture.onList = ({ offset }) => { if (offset === 100) fixture.remove(bankId, ids[removed++]); };
    }],
    ["a dropped connection on a later page", () => {
      fixture.onList = ({ offset }) => (offset >= 100 ? "drop" : undefined);
    }],
    ["an estimated total", () => {
      fixture.onList = undefined;
      fixture.switches.estimate = true;
    }],
  ];
  for (const [name, arrange] of interruptions) {
    arrange();
    const listing = await brain(["list"]);
    expect(listing.status, name).toBe(0);
    expect(listing.json, name).toMatchObject({ status: "ok", complete: false });
    expect(typeof listing.json.reason, name).toBe("string");
    const status = (await brain(["status"])).json;
    expect(status, name).toMatchObject({ status: "ok", complete: false });
    const correction = await correct();
    expect(outcome(correction), name).toEqual([1, "conflict"]);
  }
  expect(removed).toBeGreaterThan(0);
  expect(fixture.count("POST")).toBe(0);

  fixture.switches.estimate = false;
  expect(outcome(await correct())).toEqual([0, "stored"]);
}, 120_000);

test("a text search reports whether the server returned every match", async () => {
  const { fixture, brain } = await setup();
  await stored(brain, { topic: "search-one", title: "Search" }, "First body with the word needle.");
  await stored(brain, { topic: "search-two", title: "Search" }, "Second body with the word needle.");
  const search = async (query) => (await brain(["list", "--query", query])).json;

  expect(await search("needle")).toMatchObject({ complete: true, search: { query: "needle", textSearchComplete: true } });
  // Every match here is a match in the document ID. Such a document counts as received.
  const byId = await search("pstack.brain.v1");
  expect(byId.topics).toEqual([]);
  expect(byId.search.textSearchComplete).toBe(true);

  const faults = [
    ["an empty page while the total says 2", () => ({ items: [], total: 2 })],
    ["a total larger than the documents returned", () => ({ total: 3 })],
    ["an estimated total", () => ({ total_is_estimate: true })],
    ["a dropped connection", () => "drop"],
  ];
  for (const [name, fault] of faults) {
    fixture.onList = ({ query }) => (query.has("q") ? fault() : undefined);
    const listing = await search("needle");
    expect(listing.status, name).toBe("ok");
    expect(listing.complete, name).toBe(true);
    expect(listing.search.textSearchComplete, name).toBe(false);
  }
}, 60_000);
