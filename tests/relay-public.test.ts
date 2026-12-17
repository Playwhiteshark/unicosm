import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { formatCitation, citableFromPrimo } from "../src/library/citations.js";
import { PUBLIC_TOOLS, runPublicTool } from "../relay-worker/src/builtin/public.js";
import type { WorkerProfile } from "../relay-worker/src/builtin/profiles.js";

// The Worker's library_suggest and library_cite over a fake Primo (synthetic records).
const PRIMO = "https://primo.example.edu/primaws/rest/pub";
const profile: WorkerProfile = {
  id: "example",
  name: "Example University",
  modules: ["library"],
  library: { baseUrl: `${PRIMO}/`, vid: "44EX_INST:EX", scope: "MyInst_and_CI" },
};

const DOCS: Record<string, unknown> = {
  a1: { pnx: { control: { recordid: ["a1"] }, display: { title: ["First book"], type: ["book"], creator: ["Writer, Ada"], publisher: ["Example Press"], creationdate: ["2019"] }, addata: {} } },
  b2: { pnx: { control: { recordid: ["b2"] }, display: { title: ["An article"], type: ["article"], creator: ["Author, Bob"] }, addata: { au: ["Structured, Bea"], jtitle: ["Journal"], date: ["2021"] } } },
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function fakePrimo(respond: (url: URL) => Response = defaultPrimo) {
  const urls: URL[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight -= 1;
    return respond(url);
  }) as typeof fetch;
  return { urls, maxInFlight: () => maxInFlight };
}

function defaultPrimo(url: URL): Response {
  const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
  if (url.pathname.includes("/pnxs/L/") && id in DOCS) return Response.json(DOCS[id]);
  // A record the catalogue answers without a pnx is "not found"; an HTTP error is "couldn't reach".
  if (url.pathname.includes("/pnxs/L/") && id.startsWith("missing")) return Response.json({});
  if (url.pathname.endsWith("/suggest")) {
    return Response.json({ response: { docs: url.searchParams.get("q") === "rob" ? [{ text: "robotics" }, {}, { text: "robot arms" }] : [] } });
  }
  return new Response("not found", { status: 404 });
}

const NOTE = "-- Note: verify citations before submission. Automated formatting may not cover all edge cases.";

test("library_cite formats found records in order, lists missing and unreachable ones and adds the note", async () => {
  const primo = fakePrimo();
  const result = await runPublicTool(profile, "library_cite", { recordIds: ["a1", "missing1", "zz", "b2", "a1"], style: "harvard" });
  const a1 = formatCitation(citableFromPrimo(DOCS.a1 as never), "harvard");
  const b2 = formatCitation(citableFromPrimo(DOCS.b2 as never), "harvard");
  assert.equal(b2.startsWith("Structured, B."), true, "the Worker keeps the structured author");
  assert.deepEqual(result, {
    ok: true,
    text: [a1, b2, "(Not found: missing1)", "(Couldn't reach the library catalogue for: zz; try these again)", NOTE].join("\n\n"),
  });
  assert.equal(primo.urls.length, 4, "a repeated ID is looked up once");
  const first = primo.urls[0]!;
  assert.equal(`${first.origin}${first.pathname}`, `${PRIMO}/pnxs/L/a1`);
  assert.deepEqual(Object.fromEntries(first.searchParams), { vid: "44EX_INST:EX", lang: "en", search_scope: "MyInst_and_CI", adaptor: "Local Search Engine" });
});

test("library_cite defaults to APA 7, refuses unknown styles and empty ID lists", async () => {
  fakePrimo();
  assert.deepEqual(await runPublicTool(profile, "library_cite", { recordIds: ["a1"] }), {
    ok: true,
    text: [formatCitation(citableFromPrimo(DOCS.a1 as never), "apa7"), NOTE].join("\n\n"),
  });
  assert.deepEqual(await runPublicTool(profile, "library_cite", { recordIds: ["a1"], style: "mla" }), {
    ok: false,
    error: 'Invalid citation style "mla". Use one of: apa7, chicago, harvard, ieee, vancouver',
  });
  assert.deepEqual(await runPublicTool(profile, "library_cite", { recordIds: [] }), { ok: false, error: "Give one or more record IDs from library_search." });
  assert.deepEqual(await runPublicTool(profile, "library_cite", {}), { ok: false, error: "Give one or more record IDs from library_search." });
  assert.deepEqual(await runPublicTool(profile, "library_cite", { recordIds: ["missing1", "missing2"] }), { ok: false, error: "No records found for the provided IDs." });
  assert.deepEqual(await runPublicTool(profile, "library_cite", { recordIds: ["missing1", "zz"] }), {
    ok: false,
    error: "Couldn't reach the library catalogue. (Not found: missing1) (Couldn't reach the library catalogue for: zz; try these again)",
  });
});

test("library_cite looks records up at most five at a time and at most forty in one call", async () => {
  const primo = fakePrimo(() => Response.json(DOCS.a1));
  const ids = Array.from({ length: 43 }, (_, index) => `id${index}`);
  const result = await runPublicTool(profile, "library_cite", { recordIds: ids });
  assert.equal(primo.urls.length, 40);
  assert.equal(primo.maxInFlight(), 5);
  assert.deepEqual(primo.urls.map((url) => url.pathname.split("/").pop()), ids.slice(0, 40));
  assert.ok(result?.ok);
  if (result?.ok) {
    const parts = result.text.split("\n\n");
    assert.equal(parts.length, 42, "forty citations, the rest named, and the note");
    assert.equal(parts[40], "(Only the first 40 records were cited in one go; ask again for: id40, id41, id42)");
  }
});

test("library_suggest lists Primo's suggestions and checks its input", async () => {
  const primo = fakePrimo();
  assert.deepEqual(await runPublicTool(profile, "library_suggest", { query: "rob" }), {
    ok: true,
    text: 'Suggestions for "rob":\n\n  - robotics\n  - robot arms',
  });
  const url = primo.urls[0]!;
  assert.equal(`${url.origin}${url.pathname}`, `${PRIMO}/suggest`);
  assert.deepEqual(Object.fromEntries(url.searchParams), { vid: "44EX_INST:EX", q: "rob", lang: "en" });
  assert.deepEqual(await runPublicTool(profile, "library_suggest", { query: "zzz" }), { ok: true, text: 'No suggestions found for "zzz".' });
  assert.deepEqual(await runPublicTool(profile, "library_suggest", { query: "   " }), { ok: false, error: "Give a partial search term." });
  assert.equal(primo.urls.length, 2, "a blank query makes no request");
  fakePrimo(() => new Response("down", { status: 503 }));
  assert.deepEqual(await runPublicTool(profile, "library_suggest", { query: "rob" }), {
    ok: false,
    error: "Getting suggestions failed: the library catalogue answered HTTP 503",
  });
});

test("library tools answer only when the library module is on, and Syracuse has no cite or suggest", async () => {
  const primo = fakePrimo();
  assert.equal(await runPublicTool({ ...profile, modules: [] }, "library_cite", { recordIds: ["a1"] }), null);
  assert.equal(await runPublicTool({ ...profile, modules: ["library"], library: undefined } as WorkerProfile, "library_suggest", { query: "rob" }), null);
  const syracuse: WorkerProfile = { ...profile, library: { type: "syracuse", baseUrl: "https://catalogue.example.edu" } };
  assert.equal(await runPublicTool(syracuse, "library_cite", { recordIds: ["a1"] }), null);
  assert.equal(await runPublicTool(syracuse, "library_suggest", { query: "rob" }), null);
  assert.deepEqual(await runPublicTool({ ...profile, library: { baseUrl: PRIMO } }, "library_cite", { recordIds: ["a1"] }), {
    ok: false,
    error: "The library profile has no Primo view ID (vid).",
  });
  assert.equal(primo.urls.length, 0);
  for (const tool of ["library_suggest", "library_cite", "study_spaces"]) assert.ok(PUBLIC_TOOLS.has(tool), tool);
});
