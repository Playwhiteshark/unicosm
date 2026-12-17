import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  fetchPrimoRecord,
  parsePrimoRecord,
  primoRecordUrl,
  upstreamSearchableRecordId,
} from "../src/providers/primo-record.js";

const BASE = "https://ucl.primo.exlibrisgroup.com/primaws/rest/pub";
const VID = "44UCL_INST:UCL_VU2";
const FIXTURES = path.join("tests", "fixtures");

// Captured from the public UCL Explore record endpoint on 15 Dec 2026.
function fixture(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function fakeFetch(body: unknown, status = 200) {
  const urls: string[] = [];
  const impl = (async (input: URL | RequestInfo) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { impl, urls };
}

test("alma record IDs use the local (L) record endpoint, CDI IDs use PC", () => {
  // Regression: the upstream lookup searched `any,contains,alma…`, which Primo
  // never matches, so every alma record from library_search was "not found".
  const local = primoRecordUrl(BASE, VID, "alma990027694130204761");
  assert.equal(local.pathname, "/primaws/rest/pub/pnxs/L/alma990027694130204761");
  assert.equal(local.searchParams.get("vid"), VID);

  const cdi = primoRecordUrl(`${BASE}/`, VID, "cdi_cambridge_corebooks_10_1017_CBO9781139013963");
  assert.equal(cdi.pathname, "/primaws/rest/pub/pnxs/PC/cdi_cambridge_corebooks_10_1017_CBO9781139013963");
});

test("print record: clean metadata plus live shelf status", async () => {
  const { impl, urls } = fakeFetch(fixture("primo-record-alma-print.json"));
  const record = await fetchPrimoRecord({ baseUrl: BASE, vid: VID, recordId: "alma990027694130204761", fetch: impl });

  assert.equal(urls.length, 1);
  assert.match(urls[0]!, /\/pnxs\/L\/alma990027694130204761\?/);
  assert.ok(record);
  assert.equal(record.recordId, "alma990027694130204761");
  assert.equal(record.title, "An introduction to mechanics / Daniel Kleppner, Robert Kolenkow.");
  assert.deepEqual(record.creators, ["Kleppner, Daniel", "Kolenkow, Robert J"]);
  assert.equal(record.year, "2014");
  assert.deepEqual(record.edition, ["Second edition."]);
  assert.deepEqual(record.isbn, ["9780521198110"]);
  assert.deepEqual(record.availability.print, [{
    library: "Science Library",
    location: "Science Library collection",
    callNumber: "PHYSICS J 5 KLE",
    status: "available",
  }]);
  assert.ok(record.availability.statuses.includes("available_in_library"));
  assert.equal(record.availability.online, true);
  assert.match(record.availability.summary, /^Print copy on the shelf at Science Library\. Online access available\.$/);
  assert.equal(
    record.exploreUrl,
    "https://ucl.primo.exlibrisgroup.com/discovery/fulldisplay?docid=alma990027694130204761&context=L&vid=44UCL_INST%3AUCL_VU2",
  );
});

test("e-book-only alma record: no print holdings, online access, bracketed year cleaned", () => {
  const record = parsePrimoRecord(fixture("primo-record-alma-ebook.json"), BASE, VID);
  assert.ok(record);
  assert.equal(record.recordId, "alma9932677770304761");
  assert.deepEqual(record.creators, ["Walker, Jearl, 1945-"]);
  assert.equal(record.year, "2022");
  assert.deepEqual(record.isbn, ["9781119773474", "9781119773511"]);
  assert.deepEqual(record.availability.print, []);
  assert.equal(record.availability.online, true);
  assert.equal(record.availability.summary, "Online access available.");
});

test("CDI record: DOI, description and full-text availability", () => {
  const record = parsePrimoRecord(fixture("primo-record-cdi.json"), BASE, VID);
  assert.ok(record);
  assert.equal(record.doi, "10.1017/CBO9781139013963");
  assert.deepEqual(record.creators, ["Kleppner, Daniel", "Kolenkow, Robert"]);
  assert.match(record.description, /^For 40 years, Kleppner and Kolenkow/);
  assert.equal(record.availability.online, true);
  assert.match(record.exploreUrl, /context=PC/);
});

test("unknown record ID returns undefined (empty search-shaped response)", async () => {
  const { impl } = fakeFetch(fixture("primo-record-not-found.json"));
  assert.equal(await fetchPrimoRecord({ baseUrl: BASE, vid: VID, recordId: "alma1234", fetch: impl }), undefined);
});

test("HTTP failures surface as errors, 404 as not found", async () => {
  const failing = fakeFetch({}, 503);
  await assert.rejects(
    fetchPrimoRecord({ baseUrl: BASE, vid: VID, recordId: "alma1", fetch: failing.impl }),
    /HTTP 503/,
  );
  const missing = fakeFetch({}, 404);
  assert.equal(await fetchPrimoRecord({ baseUrl: BASE, vid: VID, recordId: "alma1", fetch: missing.impl }), undefined);
});

test("unavailable print copies are reported, not hidden", () => {
  const record = parsePrimoRecord({
    pnx: { control: { recordid: ["alma1"] }, display: { title: ["T"] } },
    delivery: {
      availability: ["unavailable"],
      deliveryCategory: ["Alma-P"],
      holding: [{ mainLocation: "Main Library", subLocation: "Short Loan", callNumber: "X 1", availabilityStatus: "unavailable" }],
    },
  }, BASE, VID);
  assert.ok(record);
  assert.equal(record.availability.online, false);
  assert.equal(record.availability.summary, "Print copies held (unavailable); check UCL Explore for loans and requests.");
});

test("library_cite forwards alma IDs as numeric MMS IDs the upstream search can find", () => {
  assert.equal(upstreamSearchableRecordId("alma990027694130204761"), "990027694130204761");
  assert.equal(upstreamSearchableRecordId("cdi_cambridge_corebooks_10_1017_CBO9781139013963"), "cdi_cambridge_corebooks_10_1017_CBO9781139013963");
});
