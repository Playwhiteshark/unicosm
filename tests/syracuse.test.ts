import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadConfig } from "../src/config.js";
import {
  choosePageSize,
  parseSyracuseSearch,
  searchSyracuse,
  syracuseSearchUrl,
  SYRACUSE_DEFAULT_USER_AGENT,
  type FetchLike,
} from "../src/library/syracuse.js";
import { libraryType, validateProfile } from "../src/profiles.js";
import { SyracuseProvider } from "../src/providers/syracuse.js";
import { moduleText } from "../src/setup/wizard.js";

const BASE = "https://catalogue.example.edu";
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/syracuse-search.json", import.meta.url), "utf8")) as Record<string, any>;

interface Call { url: string; init: RequestInit; body: { query: Record<string, unknown> } }

/** A fake Syracuse search service over `count` synthetic records, honouring only the given page sizes. */
function fakeService(count: number, sizes = [5, 10, 25, 50]) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init = {}) => {
    const body = JSON.parse(String(init.body)) as Call["body"];
    calls.push({ url, init, body });
    const requested = Number(body.query.ResultSize);
    const size = sizes.includes(requested) ? requested : 10;
    const page = Number(body.query.Page);
    const results = [];
    for (let i = page * size; i < Math.min(count, (page + 1) * size); i += 1) {
      results.push({ FriendlyUrl: `${BASE}/Default/doc/SYRACUSE/${i}/x`, Resource: { RscBase: "SYRACUSE", RscId: String(i), Ttl: `Record ${i}` } });
    }
    return new Response(JSON.stringify({
      success: true,
      errors: [],
      d: { Results: results, Query: { Page: page, ResultSize: size }, SearchInfo: { NBResults: count, Page: page }, FacetCollectionList: [] },
    }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
  };
  return { calls, fetchImpl };
}

test("parses a Syracuse search response into bounded records", () => {
  const page = parseSyracuseSearch(fixture, BASE);
  assert.equal(page.total, 23);
  assert.equal(page.page, 0);
  assert.equal(page.pageSize, 10);
  assert.equal(page.results.length, 3, "a result without a Resource is skipped");

  const [book, ebook, video] = page.results;
  assert.deepEqual(book, {
    id: "SYRACUSE:501",
    title: "Orbital Gardening for Beginners",
    creators: ["Ada Example", "Ben Placeholder"],
    isbn: "978-0-00-000001-7",
    type: "Livre",
    format: "MONO",
    subjects: "Gardening/Space",
    description: "A made-up textbook about growing vegetables in orbit. It covers soil, light & water.",
    url: "https://catalogue.example.edu/Default/doc/SYRACUSE/501/orbital-gardening-for-beginners",
    links: [{ label: "Read online", url: "https://ebooks.example.com/books/9780000000017" }],
  });

  assert.equal(ebook?.date, "2021");
  assert.equal(ebook?.publisher, "Imaginary Press");
  assert.equal(ebook?.type, "Livre numérique");
  assert.deepEqual(ebook?.creators, []);
  assert.ok(ebook?.description && ebook.description.length <= 500 && ebook.description.endsWith("…"), "long descriptions are capped");
  assert.equal(ebook?.url, "https://catalogue.example.edu/Default/doc/SYRACUSE/502", "a record URL on another host is replaced");

  assert.equal(video?.format, "AUVI");
  assert.equal(video?.isbn, undefined);
  assert.equal(video?.links, undefined);

  assert.deepEqual(page.facets, [{
    label: "Type de document",
    values: [{ label: "Livre", count: 14 }, { label: "Vidéo", count: 6 }, { label: "Pages du site", count: 3 }],
  }]);
});

test("reports a failed Syracuse search", () => {
  assert.throws(() => parseSyracuseSearch({ success: false, message: "Scenario unknown", d: null }, BASE), /Scenario unknown/);
  assert.throws(() => parseSyracuseSearch([], BASE), /unexpected/);
});

test("builds the search request: URL, method, body and honest headers", async () => {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init = {}) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(fixture), { status: 200 });
  };
  const result = await searchSyracuse({ baseUrl: `${BASE}/`, query: "  orbital gardening ", limit: 3, page: 0, fetchImpl });

  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call?.url, "https://catalogue.example.edu/Portal/Recherche/Search.svc/Search");
  assert.equal(call?.init.method, "POST");
  const headers = call?.init.headers as Record<string, string>;
  assert.equal(headers["Content-Type"], "application/json; charset=utf-8");
  assert.equal(headers.Accept, "application/json");
  assert.equal(headers["User-Agent"], SYRACUSE_DEFAULT_USER_AGENT);
  assert.deepEqual(call?.body, {
    query: { QueryString: "orbital gardening", ResultSize: 5, Page: 0, ScenarioCode: "DEFAULT", FacetFilter: "{}", ForceSearch: true },
  });
  assert.equal(result.total, 23);
  assert.equal(result.results.length, 3);
  assert.ok(result.facets);

  await searchSyracuse({ baseUrl: BASE, query: "x", fetchImpl, userAgent: "Custom/1.0" });
  assert.equal((calls[1]?.init.headers as Record<string, string>)["User-Agent"], "Custom/1.0");
});

test("pages are 0-based in pages of limit, whatever page sizes the server offers", async () => {
  const service = fakeService(67);
  const second = await searchSyracuse({ baseUrl: BASE, query: "q", limit: 5, page: 1, fetchImpl: service.fetchImpl });
  assert.deepEqual(second.results.map((r) => r.id), ["SYRACUSE:5", "SYRACUSE:6", "SYRACUSE:7", "SYRACUSE:8", "SYRACUSE:9"]);
  assert.equal(service.calls.at(-1)?.body.query.Page, 1);

  // limit 6, page 3 = records 18-23: pages of 10 would split them, one page of 25 holds them.
  assert.equal(choosePageSize(18, 6), 25);
  assert.equal(choosePageSize(21, 7), 10);
  const odd = await searchSyracuse({ baseUrl: BASE, query: "q", limit: 6, page: 3, fetchImpl: service.fetchImpl });
  assert.deepEqual(odd.results.map((r) => r.id), [18, 19, 20, 21, 22, 23].map((i) => `SYRACUSE:${i}`));
  assert.deepEqual([service.calls.at(-1)?.body.query.Page, service.calls.at(-1)?.body.query.ResultSize], [0, 25]);

  // A window across two server pages of 50 takes two requests.
  const big = fakeService(200);
  const across = await searchSyracuse({ baseUrl: BASE, query: "q", limit: 30, page: 1, fetchImpl: big.fetchImpl });
  assert.deepEqual(across.results.map((r) => r.id), Array.from({ length: 30 }, (_, i) => `SYRACUSE:${30 + i}`));
  assert.deepEqual(big.calls.map((call) => [call.body.query.Page, call.body.query.ResultSize]), [[0, 50], [1, 50]]);

  // The last page stops at the total.
  const last = await searchSyracuse({ baseUrl: BASE, query: "q", limit: 10, page: 6, fetchImpl: service.fetchImpl });
  assert.equal(last.results.length, 7);

  // A server that only offers 10 per page still yields the right window.
  const tens = fakeService(67, [10]);
  const fallback = await searchSyracuse({ baseUrl: BASE, query: "q", limit: 5, page: 3, fetchImpl: tens.fetchImpl });
  assert.deepEqual(fallback.results.map((r) => r.id), [15, 16, 17, 18, 19].map((i) => `SYRACUSE:${i}`));
  assert.ok(tens.calls.length <= 3);
});

test("refuses non-https catalogues and explains a browser-check answer", async () => {
  assert.throws(() => syracuseSearchUrl("http://catalogue.example.edu"), /https/);
  const blocked: FetchLike = async () => new Response("<title>Vérification de votre navigateur</title>", { status: 403 });
  await assert.rejects(searchSyracuse({ baseUrl: BASE, query: "q", fetchImpl: blocked }), /HTTP 403 \(the catalogue's browser check/);
});

test("library_search tool returns bounded JSON and errors as tool errors", async () => {
  const provider = new SyracuseProvider({ enabled: true, baseUrl: BASE }, async () => new Response(JSON.stringify(fixture), { status: 200 }));
  const ok = await provider.search("orbital gardening", 2, 0, false);
  assert.equal("isError" in ok, false);
  const body = JSON.parse(ok.content[0]!.text) as Record<string, any>;
  assert.equal(body.provider, "syracuse");
  assert.equal(body.total, 23);
  assert.equal(body.results.length, 2);
  assert.equal(body.hasMore, true);
  assert.equal(body.facets, undefined);
  assert.ok(JSON.parse((await provider.search("orbital gardening", 2, 0, true)).content[0]!.text).facets);

  const failing = new SyracuseProvider({ enabled: true, baseUrl: BASE }, async () => new Response("down", { status: 502 }));
  const failed = await failing.search("q", 5, 0, false);
  assert.equal("isError" in failed && failed.isError, true);
  assert.match(failed.content[0]!.text, /HTTP 502/);
});

test("profiles: library type defaults to primo; syracuse needs only an https baseUrl", () => {
  const primo = validateProfile({ name: "X", moodleUrl: "https://m", library: { baseUrl: "https://p/primaws/rest/pub", vid: "V", institutionName: "X" } }, "x");
  assert.equal(libraryType(primo.library), "primo");
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "https://m", library: { baseUrl: "https://p", vid: "V" } }, "x"), /library\.institutionName/);
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "https://m", library: { type: "primo", baseUrl: "https://p" } }, "x"), /library\.vid/);

  const syracuse = validateProfile({ name: "X", moodleUrl: "https://m", library: { type: "syracuse", baseUrl: "https://catalogue.example.edu" } }, "x");
  assert.equal(libraryType(syracuse.library), "syracuse");
  assert.equal(moduleText("library", syracuse), "Library catalogue search (Archimed Syracuse)");
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "https://m", library: { type: "syracuse", baseUrl: "http://catalogue.example.edu" } }, "x"), /library\.baseUrl.*https/);
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "https://m", library: { type: "syracuse" } }, "x"), /library\.baseUrl/);
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "https://m", library: { type: "koha", baseUrl: "https://k" } }, "x"), /library\.type/);
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "https://m", library: "https://k" }, "x"), /must be an object/);
});

test("config: a syracuse profile turns on the Syracuse library, not Primo", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unicosm-syracuse-"));
  const file = path.join(dir, "example-school.json");
  fs.writeFileSync(file, JSON.stringify({
    name: "Example School",
    moodleUrl: "https://moodle.example.edu",
    modules: ["library"],
    library: { type: "syracuse", baseUrl: "https://catalogue.example.edu/" },
  }));
  const keys = ["UNICOSM_PROFILE", "UNICOSM_PROVIDERS", "PRIMO_BASE_URL", "UCL_STUDY_DISABLE_PRIMO"] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    process.env.UNICOSM_PROFILE = file;
    process.env.PRIMO_BASE_URL = "https://primo.example.org/primaws/rest/pub";
    const config = loadConfig();
    assert.equal(config.libraryType, "syracuse");
    assert.ok(config.providers.has("library"));
    assert.deepEqual(config.syracuse, { enabled: true, baseUrl: "https://catalogue.example.edu" });
    assert.equal(config.primo.enabled, false);

    process.env.UNICOSM_PROFILE = "ucl";
    const ucl = loadConfig();
    assert.equal(ucl.libraryType, "primo");
    assert.equal(ucl.syracuse.enabled, false);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
