import assert from "node:assert/strict";
import { mock, test } from "node:test";

import {
  chunkText,
  documentStatus,
  ftsQuery,
  MAX_CACHED_DOCUMENTS,
  searchDocuments,
  storeDocument,
  type CachedDocumentInput,
} from "../relay-worker/src/builtin/documents.js";

/*
 * The Worker's document cache runs on Durable Object SQLite. Here a tiny
 * adapter gives Node's built-in SQLite the same `sql.exec(query, ...bindings)`
 * shape (a cursor with .one() and .toArray()), so the real queries, FTS5 table
 * and BM25 ranking are exercised. Documents are synthetic.
 */

type Row = Record<string, unknown>;
interface Cursor { one(): Row; toArray(): Row[] }
interface FakeSql { exec(query: string, ...bindings: unknown[]): Cursor }

type DatabaseCtor = new (path: string) => { prepare(sql: string): { all(...params: unknown[]): Row[] } };
let DatabaseSync: DatabaseCtor | undefined;
let skipReason: string | undefined;
try {
  ({ DatabaseSync } = (await import("node:sqlite")) as unknown as { DatabaseSync: DatabaseCtor });
  const probe = new DatabaseSync(":memory:");
  probe.prepare("CREATE VIRTUAL TABLE probe USING fts5(text, tokenize = 'porter unicode61')").all();
} catch (error) {
  skipReason = `node:sqlite with FTS5 is not available here (${(error as Error).message})`;
}

function memorySql(): FakeSql {
  const db = new DatabaseSync!(":memory:");
  return {
    exec(query, ...bindings) {
      // Rows from node:sqlite have a null prototype; copy them so they compare like plain objects.
      const rows = db.prepare(query).all(...bindings).map((row) => ({ ...row }));
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error(`Expected exactly one row, got ${rows.length}`);
          return rows[0]!;
        },
      };
    },
  };
}

// The module types its argument as Cloudflare's SqlStorage; the adapter has the part it uses.
const store = (sql: FakeSql, doc: CachedDocumentInput) => storeDocument(sql as never, doc);
const search = (sql: FakeSql, query: string, options?: Parameters<typeof searchDocuments>[2]) => searchDocuments(sql as never, query, options);
const status = (sql: FakeSql) => documentStatus(sql as never);

function doc(overrides: Partial<CachedDocumentInput> = {}): CachedDocumentInput {
  return {
    sourceKey: "moodle:course:7:module:701:file:L1.pdf",
    title: "L1.pdf",
    mimeType: "application/pdf",
    courseId: 7,
    moduleId: 701,
    moduleName: "Week 1 slides",
    truncated: false,
    text: "# Kinematics\n\nForward kinematics maps joint angles to the pose of the end effector.\n\n# Dynamics\n\nTorques and forces drive the arm.",
    ...overrides,
  };
}

// BM25 gives a term found in half or more of the chunks an IDF of about zero, which the
// 4-decimal score rounds to 0; unrelated documents make the searched terms rare, as in a real cache.
const FILLER = 6;
function addFiller(sql: FakeSql): void {
  for (let index = 0; index < FILLER; index += 1) store(sql, doc({ sourceKey: `filler-${index}`, courseId: 99, text: `Unrelated filler about lunch menus, number ${index}.` }));
}

const sqliteTest = (name: string, fn: () => void | Promise<void>, options: { todo?: string } = {}) =>
  test(name, { ...(skipReason ? { skip: skipReason } : {}), ...options }, fn);

sqliteTest("a stored passage is found with its provenance, a positive score and a marked snippet", () => {
  const sql = memorySql();
  addFiller(sql);
  store(sql, doc());
  const result = search(sql, "  joint kinematics  ");
  assert.equal(result.query, "joint kinematics");
  assert.equal(result.cachedDocuments, 1 + FILLER);
  assert.equal(result.matches.length, 1);
  const match = result.matches[0]!;
  assert.equal(match.title, "L1.pdf");
  assert.equal(match.provider, "moodle");
  assert.equal(match.sourceKey, "moodle:course:7:module:701:file:L1.pdf");
  assert.equal(match.heading, "Kinematics");
  assert.deepEqual(match.provenance, { mimeType: "application/pdf", courseId: 7, moduleId: 701, moduleName: "Week 1 slides" });
  assert.ok(match.score > 0, `score ${match.score} should be positive`);
  assert.match(match.snippet, /\*\*kinematics\*\*/);
  assert.match(match.snippet, /\*\*joint\*\*/);
  assert.doesNotMatch(match.snippet, /Torques/, "the snippet comes from the matching chunk only");
  assert.match(match.cachedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  const dynamics = search(sql, "torques").matches;
  assert.equal(dynamics.length, 1);
  assert.equal(dynamics[0]!.heading, "Dynamics");
  assert.deepEqual(search(sql, "spectroscopy").matches, []);
});

sqliteTest("a document without course or module details keeps only its MIME type in provenance", () => {
  const sql = memorySql();
  store(sql, { sourceKey: "moodle:file:x", title: "notes.txt", mimeType: "text/plain", truncated: true, text: "Plain notes about entropy." });
  const [match] = search(sql, "entropy").matches;
  assert.deepEqual(match!.provenance, { mimeType: "text/plain" });
  assert.equal("heading" in match!, false, "no heading key when the chunk has none");
});

sqliteTest("better matches rank first", () => {
  const sql = memorySql();
  addFiller(sql);
  store(sql, doc({ sourceKey: "once", title: "once.pdf", text: "Gradient appears here once among many other unrelated words about lunch and weather." }));
  store(sql, doc({ sourceKey: "often", title: "often.pdf", text: "Gradient descent follows the gradient; the gradient points uphill." }));
  const matches = search(sql, "gradient").matches;
  assert.deepEqual(matches.map((m) => m.sourceKey), ["often", "once"]);
  assert.ok(matches[0]!.score > matches[1]!.score);
});

sqliteTest("storing the same sourceKey again replaces the document instead of duplicating it", () => {
  const sql = memorySql();
  store(sql, doc({ text: "Old text about photosynthesis." }));
  store(sql, doc({ title: "L1 v2.pdf", text: "New text about mitochondria." }));
  assert.equal(status(sql).cachedDocuments, 1);
  assert.equal(status(sql).totalCharacters, "New text about mitochondria.".length);
  assert.deepEqual(search(sql, "photosynthesis").matches, [], "the old chunks are gone");
  const matches = search(sql, "mitochondria").matches;
  assert.equal(matches.length, 1);
  assert.equal(matches[0]!.title, "L1 v2.pdf");
  assert.deepEqual(
    sql.exec("SELECT COUNT(*) AS n FROM document_chunks WHERE source_key = ?", doc().sourceKey).one(),
    { n: 1 },
  );
});

sqliteTest("the courseId filter keeps other courses out", () => {
  const sql = memorySql();
  store(sql, doc({ sourceKey: "c7", courseId: 7, text: "Entropy in thermodynamics." }));
  store(sql, doc({ sourceKey: "c8", courseId: 8, text: "Entropy in information theory." }));
  assert.deepEqual(search(sql, "entropy").matches.map((m) => m.sourceKey).sort(), ["c7", "c8"]);
  assert.deepEqual(search(sql, "entropy", { courseId: 8 }).matches.map((m) => m.sourceKey), ["c8"]);
  assert.deepEqual(search(sql, "entropy", { courseId: 7 }).matches.map((m) => m.sourceKey), ["c7"]);
  assert.deepEqual(search(sql, "entropy", { courseId: 9 }).matches, []);
});

sqliteTest("a provider other than moodle finds nothing; moodle and no provider search normally", () => {
  const sql = memorySql();
  store(sql, doc());
  const other = search(sql, "kinematics", { provider: "panopto" });
  assert.deepEqual(other, { query: "kinematics", cachedDocuments: 1, matches: [] });
  assert.equal(search(sql, "kinematics", { provider: "moodle" }).matches.length, 1);
  assert.equal(search(sql, "kinematics").matches.length, 1);
});

sqliteTest("an empty or punctuation-only query returns no matches without an FTS error", () => {
  const sql = memorySql();
  store(sql, doc());
  assert.deepEqual(search(sql, ""), { query: "", cachedDocuments: 1, matches: [] });
  assert.deepEqual(search(sql, " ?!* "), { query: "?!*", cachedDocuments: 1, matches: [] });
  assert.equal(search(sql, 'kinematics" OR NEAR(').matches.length, 1, "FTS syntax in the query is neutralised");
});

sqliteTest("the limit is clamped to 1-20 and defaults to 8", () => {
  const sql = memorySql();
  for (let index = 0; index < 25; index += 1) store(sql, doc({ sourceKey: `d${index}`, text: `Common topic number ${index}.` }));
  assert.equal(search(sql, "common").matches.length, 8);
  assert.equal(search(sql, "common", { limit: 1 }).matches.length, 1);
  assert.equal(search(sql, "common", { limit: 0 }).matches.length, 1);
  assert.equal(search(sql, "common", { limit: 100 }).matches.length, 20);
});

sqliteTest("document status counts documents and characters", () => {
  const sql = memorySql();
  assert.deepEqual(status(sql), {
    location: "this Worker's StudentVault (your Cloudflare account)",
    cachedDocuments: 0,
    totalCharacters: 0,
    providers: [],
    limits: { documents: 300, characters: 40_000_000 },
  });
  store(sql, doc({ sourceKey: "a", text: "abc" }));
  store(sql, doc({ sourceKey: "b", text: "defgh" }));
  const value = status(sql);
  assert.equal(value.cachedDocuments, 2);
  assert.equal(value.totalCharacters, 8);
  assert.deepEqual(value.providers, ["moodle"]);
});

sqliteTest("past MAX_CACHED_DOCUMENTS the oldest document is dropped, chunks and all", () => {
  assert.equal(MAX_CACHED_DOCUMENTS, 300);
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-07T09:00:00Z") });
  try {
    const sql = memorySql();
    for (let index = 0; index < MAX_CACHED_DOCUMENTS; index += 1) {
      store(sql, doc({ sourceKey: `doc-${index}`, text: `Document marker${index} text.` }));
      mock.timers.tick(1_000);
    }
    assert.equal(status(sql).cachedDocuments, 300);
    // Reading doc-0 again makes it the newest, so doc-1 becomes the oldest.
    store(sql, doc({ sourceKey: "doc-0", text: "Document marker0 text." }));
    mock.timers.tick(1_000);
    store(sql, doc({ sourceKey: "doc-300", text: "Document marker300 text." }));
    assert.equal(status(sql).cachedDocuments, 300);
    assert.deepEqual(search(sql, "marker1").matches, [], "the oldest document is no longer found");
    assert.deepEqual(sql.exec("SELECT COUNT(*) AS n FROM documents WHERE source_key = 'doc-1'").one(), { n: 0 });
    assert.deepEqual(sql.exec("SELECT COUNT(*) AS n FROM document_chunks WHERE source_key = 'doc-1'").one(), { n: 0 });
    assert.equal(search(sql, "marker0").matches.length, 1, "the re-read document stays");
    assert.equal(search(sql, "marker2").matches.length, 1);
    assert.equal(search(sql, "marker300").matches.length, 1);
  } finally {
    mock.timers.reset();
  }
});

test("ftsQuery quotes lowercase terms, drops punctuation and one-letter words, and handles empty input", () => {
  assert.equal(ftsQuery("What's C++ & AI?"), '"what" OR "ai"');
  assert.equal(ftsQuery('kinematics" OR NEAR('), '"kinematics" OR "or" OR "near"');
  assert.equal(ftsQuery("Robot robot ROBOT arm"), '"robot" OR "arm"');
  assert.equal(ftsQuery("Café naïve 2030"), '"café" OR "naïve" OR "2030"');
  assert.equal(ftsQuery(""), null);
  assert.equal(ftsQuery("   "), null);
  assert.equal(ftsQuery("?!* -- ()"), null);
  assert.equal(ftsQuery("a b c"), null);
  const many = Array.from({ length: 30 }, (_, index) => `term${index}`).join(" ");
  assert.equal(ftsQuery(many)!.split(" OR ").length, 24, "at most 24 terms");
});

test("chunkText keeps the nearest Markdown heading with each chunk", () => {
  const text = "Preface without a heading.\n\n# Intro\n\nFirst paragraph.\n\nSecond paragraph.\n\n## Methods\n\nHow it was done.";
  assert.deepEqual(chunkText(text), [
    { text: "Preface without a heading." },
    { heading: "Intro", text: "# Intro\n\nFirst paragraph.\n\nSecond paragraph." },
    { heading: "Methods", text: "## Methods\n\nHow it was done." },
  ]);
  assert.deepEqual(chunkText(""), []);
  assert.deepEqual(chunkText("\n\n\n\n"), []);
  assert.deepEqual(chunkText("#hashtag is not a heading\n\nmore"), [{ text: "#hashtag is not a heading\n\nmore" }]);
});

test("chunkText joins short paragraphs up to about 1600 characters and splits over-long ones", () => {
  const p = (letter: string, length: number) => letter.repeat(length);
  // 700 + 2 + 700 fits; a third 700-character paragraph starts a new chunk.
  assert.deepEqual(chunkText([p("a", 700), p("b", 700), p("c", 700)].join("\n\n")), [
    { text: `${p("a", 700)}\n\n${p("b", 700)}` },
    { text: p("c", 700) },
  ]);
  // A 5000-character paragraph (over 2400) is cut into 1600-character pieces, keeping the heading.
  const chunks = chunkText(`# Long\n\n${p("x", 5000)}\n\nAfter.`);
  assert.deepEqual(chunks.map((chunk) => chunk.text.length), ["# Long".length, 1600, 1600, 1600, 200, "After.".length]);
  assert.ok(chunks.every((chunk) => chunk.heading === "Long"));
  assert.equal(chunks.slice(1, 5).map((chunk) => chunk.text).join(""), p("x", 5000));
  // A 2000-character paragraph is long but under 2400, so it stays whole.
  assert.deepEqual(chunkText(p("y", 2000)), [{ text: p("y", 2000) }]);
});

test("chunkText splits CRLF text the same way as LF text", () => {
  const lf = "# Intro\n\nFirst paragraph.\n\n## Methods\n\nHow it was done.";
  const crlf = lf.replace(/\n/g, "\r\n");
  assert.deepEqual(chunkText(crlf), chunkText(lf));
  assert.equal(chunkText(crlf).length, 2);
});
