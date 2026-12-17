/**
 * The Worker's document cache: text of Moodle files the student explicitly
 * read with moodle_read_resource, kept in their own StudentVault Durable Object
 * (SQLite) so document_search can find passages again later. Nothing is
 * crawled or pre-fetched. It is disposable: "Forget everything" on /setup
 * deletes it with the sign-ins, and the oldest documents are dropped past the
 * limits below. Searching uses SQLite FTS5 (BM25 ranking) inside the object.
 */

export const MAX_CACHED_DOCUMENTS = 300;
export const MAX_CACHED_CHARACTERS = 40_000_000;
const CHUNK_CHARS = 1_600;
const MAX_CHUNK_CHARS = 2_400;
const SNIPPET_TOKENS = 48;

export interface CachedDocumentInput {
  sourceKey: string;
  title: string;
  mimeType: string;
  courseId?: number;
  moduleId?: number;
  moduleName?: string;
  truncated: boolean;
  text: string;
}

export interface DocumentMatch {
  score: number;
  title: string;
  provider: "moodle";
  sourceKey: string;
  heading?: string;
  snippet: string;
  cachedAt: string;
  provenance: { mimeType: string; courseId?: number; moduleId?: number; moduleName?: string };
}

type Sql = SqlStorage;

export function ensureDocumentTables(sql: Sql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS documents (
    source_key TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    course_id INTEGER,
    module_id INTEGER,
    module_name TEXT,
    truncated INTEGER NOT NULL,
    characters INTEGER NOT NULL,
    cached_at TEXT NOT NULL
  )`);
  sql.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks USING fts5(
    text, heading, title, source_key UNINDEXED, tokenize = 'porter unicode61'
  )`);
}

/** Split text into passages of about CHUNK_CHARS, keeping the nearest Markdown heading with each. */
export function chunkText(text: string): Array<{ heading?: string; text: string }> {
  const chunks: Array<{ heading?: string; text: string }> = [];
  let heading: string | undefined;
  let current = "";
  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push({ ...(heading ? { heading } : {}), text: trimmed });
    current = "";
  };
  for (const paragraph of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const headingMatch = /^#{1,6}\s+(.+)$/m.exec(paragraph.trim());
    if (headingMatch && paragraph.trim().startsWith("#")) {
      flush();
      heading = headingMatch[1]!.trim().slice(0, 200);
    }
    if (current.length + paragraph.length > CHUNK_CHARS && current) flush();
    if (paragraph.length > MAX_CHUNK_CHARS) {
      for (let i = 0; i < paragraph.length; i += CHUNK_CHARS) {
        current = paragraph.slice(i, i + CHUNK_CHARS);
        flush();
      }
      continue;
    }
    current += (current ? "\n\n" : "") + paragraph;
  }
  flush();
  return chunks;
}

export function storeDocument(sql: Sql, doc: CachedDocumentInput): void {
  ensureDocumentTables(sql);
  sql.exec("DELETE FROM document_chunks WHERE source_key = ?", doc.sourceKey);
  sql.exec(
    `INSERT OR REPLACE INTO documents (source_key, title, mime_type, course_id, module_id, module_name, truncated, characters, cached_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    doc.sourceKey, doc.title, doc.mimeType, doc.courseId ?? null, doc.moduleId ?? null, doc.moduleName ?? null,
    doc.truncated ? 1 : 0, doc.text.length, new Date().toISOString(),
  );
  for (const chunk of chunkText(doc.text)) {
    sql.exec("INSERT INTO document_chunks (text, heading, title, source_key) VALUES (?, ?, ?, ?)", chunk.text, chunk.heading ?? "", doc.title, doc.sourceKey);
  }
  trimDocuments(sql);
}

/** Drop the oldest documents until the cache is inside its limits. */
function trimDocuments(sql: Sql): void {
  for (;;) {
    const totals = sql.exec<{ count: number; characters: number | null }>("SELECT COUNT(*) AS count, SUM(characters) AS characters FROM documents").one();
    if (totals.count <= MAX_CACHED_DOCUMENTS && (totals.characters ?? 0) <= MAX_CACHED_CHARACTERS) return;
    const oldest = sql.exec<{ source_key: string }>("SELECT source_key FROM documents ORDER BY cached_at ASC LIMIT 1").toArray()[0];
    if (!oldest) return;
    sql.exec("DELETE FROM document_chunks WHERE source_key = ?", oldest.source_key);
    sql.exec("DELETE FROM documents WHERE source_key = ?", oldest.source_key);
  }
}

export function clearDocuments(sql: Sql): void {
  ensureDocumentTables(sql);
  sql.exec("DELETE FROM document_chunks");
  sql.exec("DELETE FROM documents");
}

export function documentStatus(sql: Sql) {
  ensureDocumentTables(sql);
  const totals = sql.exec<{ count: number; characters: number | null }>("SELECT COUNT(*) AS count, SUM(characters) AS characters FROM documents").one();
  return {
    location: "this Worker's StudentVault (your Cloudflare account)",
    cachedDocuments: totals.count,
    totalCharacters: totals.characters ?? 0,
    providers: totals.count ? ["moodle"] : [],
    limits: { documents: MAX_CACHED_DOCUMENTS, characters: MAX_CACHED_CHARACTERS },
  };
}

/** Turn free text into an FTS5 query of quoted terms joined by OR, so punctuation can't break the syntax. */
export function ftsQuery(query: string): string | null {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((term) => term.length > 1) ?? [];
  if (!terms.length) return null;
  return [...new Set(terms)].slice(0, 24).map((term) => `"${term}"`).join(" OR ");
}

export function searchDocuments(sql: Sql, query: string, options: { limit?: number; courseId?: number; provider?: string } = {}) {
  ensureDocumentTables(sql);
  const limit = Math.max(1, Math.min(20, Math.trunc(options.limit ?? 8)));
  const cachedDocuments = sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM documents").one().count;
  const match = ftsQuery(query);
  if (!match || (options.provider && options.provider !== "moodle")) return { query: query.trim(), cachedDocuments, matches: [] as DocumentMatch[] };
  const rows = sql.exec<{
    score: number; snippet: string; heading: string; title: string; source_key: string;
    mime_type: string; course_id: number | null; module_id: number | null; module_name: string | null; cached_at: string;
  }>(
    `SELECT bm25(document_chunks, 1.0, 1.2, 1.8) AS score,
            snippet(document_chunks, 0, '**', '**', ' … ', ${SNIPPET_TOKENS}) AS snippet,
            document_chunks.heading AS heading, document_chunks.title AS title, document_chunks.source_key AS source_key,
            d.mime_type, d.course_id, d.module_id, d.module_name, d.cached_at
       FROM document_chunks JOIN documents d ON d.source_key = document_chunks.source_key
      WHERE document_chunks MATCH ?${options.courseId !== undefined ? " AND d.course_id = ?" : ""}
      ORDER BY score LIMIT ?`,
    ...(options.courseId !== undefined ? [match, options.courseId, limit] : [match, limit]),
  ).toArray();
  const matches: DocumentMatch[] = rows.map((row) => ({
    // bm25() is lower-is-better and negative; report it as a positive score like the local cache.
    score: Number((-row.score).toFixed(4)),
    title: row.title,
    provider: "moodle",
    sourceKey: row.source_key,
    ...(row.heading ? { heading: row.heading } : {}),
    snippet: row.snippet,
    cachedAt: row.cached_at,
    provenance: {
      mimeType: row.mime_type,
      ...(row.course_id !== null ? { courseId: row.course_id } : {}),
      ...(row.module_id !== null ? { moduleId: row.module_id } : {}),
      ...(row.module_name ? { moduleName: row.module_name } : {}),
    },
  }));
  return { query: query.trim(), cachedDocuments, matches };
}
