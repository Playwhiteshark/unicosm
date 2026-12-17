import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type CachedExtractionFormat = "markdown" | "text";

export interface DocumentCacheProvenance {
  provider: string;
  sourceKey: string;
  title: string;
  mimeType: string;
  courseId?: number;
  moduleId?: number;
  moduleName?: string;
  sectionId?: number;
  sectionNumber?: number;
  sectionName?: string;
}

export interface CacheExtractedDocumentInput {
  provenance: DocumentCacheProvenance;
  format: CachedExtractionFormat;
  text: string;
  truncated: boolean;
  contentHash: string;
}

export interface DocumentSearchOptions {
  limit?: number;
  provider?: string;
  courseId?: number;
}

export interface DocumentSearchMatch {
  score: number;
  title: string;
  provider: string;
  sourceKey: string;
  heading?: string;
  snippet: string;
  cachedAt: string;
  provenance: Omit<DocumentCacheProvenance, "provider" | "sourceKey" | "title" | "mimeType"> & {
    mimeType: string;
  };
}

interface CachedDocumentRecord {
  schemaVersion: 1;
  sourceKey: string;
  provider: string;
  title: string;
  mimeType: string;
  format: CachedExtractionFormat;
  contentHash: string;
  cachedAt: string;
  truncated: boolean;
  provenance: Omit<DocumentCacheProvenance, "provider" | "sourceKey" | "title" | "mimeType">;
  text: string;
}

interface SearchChunk {
  record: CachedDocumentRecord;
  heading?: string;
  text: string;
  terms: string[];
  termCounts: Map<string, number>;
  titleTerms: Set<string>;
  headingTerms: Set<string>;
}

const SCHEMA_VERSION = 1 as const;
const MAX_SEARCH_LIMIT = 20;
const MAX_SNIPPET_CHARS = 900;
const TARGET_CHUNK_CHARS = 1_600;
const MAX_CHUNK_CHARS = 2_400;
const K1 = 1.2;
const B = 0.75;

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have", "in", "is", "it",
  "of", "on", "or", "that", "the", "this", "to", "was", "were", "will", "with", "you", "your",
]);

export class DocumentCache {
  readonly rootDirectory: string;

  constructor(rootDirectory: string) {
    this.rootDirectory = path.resolve(rootDirectory);
  }

  /**
   * Where the cache is, for status and messages: from the home folder ("~/...")
   * when it is inside it, so it reads the same whichever folder an assistant
   * started Unicosm in and doesn't show the username; otherwise the full path.
   */
  get displayPath(): string {
    return homeRelative(this.rootDirectory);
  }

  async put(input: CacheExtractedDocumentInput): Promise<{ changed: boolean; contentHash: string }> {
    const sourceKey = input.provenance.sourceKey.trim();
    if (!sourceKey) throw new Error("Cache sourceKey must not be empty.");
    if (!/^[a-f0-9]{64}$/i.test(input.contentHash)) {
      throw new Error("Cache contentHash must be a SHA-256 hex digest.");
    }

    const existing = await this.readBySourceKey(sourceKey);
    const changed = existing?.contentHash !== input.contentHash
      || existing?.format !== input.format
      || existing?.text !== input.text;

    const {
      provider,
      title,
      mimeType,
      courseId,
      moduleId,
      moduleName,
      sectionId,
      sectionNumber,
      sectionName,
    } = input.provenance;

    const record: CachedDocumentRecord = {
      schemaVersion: SCHEMA_VERSION,
      sourceKey,
      provider,
      title,
      mimeType,
      format: input.format,
      contentHash: input.contentHash.toLowerCase(),
      cachedAt: new Date().toISOString(),
      truncated: input.truncated,
      provenance: {
        ...(courseId !== undefined ? { courseId } : {}),
        ...(moduleId !== undefined ? { moduleId } : {}),
        ...(moduleName ? { moduleName } : {}),
        ...(sectionId !== undefined ? { sectionId } : {}),
        ...(sectionNumber !== undefined ? { sectionNumber } : {}),
        ...(sectionName ? { sectionName } : {}),
      },
      text: input.text,
    };

    await fs.mkdir(this.recordsDirectory(), { recursive: true });
    await fs.writeFile(this.recordPath(sourceKey), `${JSON.stringify(record, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });

    return { changed, contentHash: record.contentHash };
  }

  async status(): Promise<{
    path: string;
    schemaVersion: number;
    cachedDocuments: number;
    totalCharacters: number;
    providers: string[];
  }> {
    const records = await this.readAll();
    return {
      path: this.displayPath,
      schemaVersion: SCHEMA_VERSION,
      cachedDocuments: records.length,
      totalCharacters: records.reduce((total, record) => total + record.text.length, 0),
      providers: [...new Set(records.map((record) => record.provider))].sort(),
    };
  }

  async search(query: string, options: DocumentSearchOptions = {}): Promise<{
    query: string;
    cachedDocuments: number;
    searchedChunks: number;
    matches: DocumentSearchMatch[];
  }> {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) throw new Error("Search query must not be empty.");

    const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(options.limit ?? 8)));
    const records = (await this.readAll()).filter((record) => {
      if (options.provider && record.provider !== options.provider) return false;
      if (options.courseId !== undefined && record.provenance.courseId !== options.courseId) return false;
      return true;
    });

    const queryTerms = unique(tokenize(trimmedQuery));
    if (queryTerms.length === 0) {
      return { query: trimmedQuery, cachedDocuments: records.length, searchedChunks: 0, matches: [] };
    }

    const chunks = records.flatMap((record) => chunksForRecord(record));
    if (chunks.length === 0) {
      return { query: trimmedQuery, cachedDocuments: records.length, searchedChunks: 0, matches: [] };
    }

    const documentFrequency = new Map<string, number>();
    for (const term of queryTerms) {
      let count = 0;
      for (const chunk of chunks) {
        if (chunk.termCounts.has(term) || chunk.titleTerms.has(term) || chunk.headingTerms.has(term)) count += 1;
      }
      documentFrequency.set(term, count);
    }

    const averageLength = chunks.reduce((total, chunk) => total + chunk.terms.length, 0) / Math.max(1, chunks.length);
    const normalizedPhrase = normalizeSearchText(trimmedQuery);

    const scored = chunks.flatMap((chunk) => {
      let score = 0;
      const chunkLength = Math.max(1, chunk.terms.length);

      for (const term of queryTerms) {
        const df = documentFrequency.get(term) ?? 0;
        if (df === 0) continue;
        const idf = Math.log(1 + ((chunks.length - df + 0.5) / (df + 0.5)));
        const tf = chunk.termCounts.get(term) ?? 0;
        if (tf > 0) {
          const denominator = tf + K1 * (1 - B + B * (chunkLength / Math.max(1, averageLength)));
          score += idf * ((tf * (K1 + 1)) / denominator);
        }
        if (chunk.titleTerms.has(term)) score += idf * 1.8;
        if (chunk.headingTerms.has(term)) score += idf * 1.2;
      }

      if (normalizedPhrase.length >= 4 && normalizeSearchText(chunk.text).includes(normalizedPhrase)) {
        score += 2.5;
      }
      if (score <= 0) return [];

      const { provider, sourceKey, title, mimeType, cachedAt, provenance } = chunk.record;
      const match: DocumentSearchMatch = {
        score: Number(score.toFixed(4)),
        title,
        provider,
        sourceKey,
        ...(chunk.heading ? { heading: chunk.heading } : {}),
        snippet: buildSnippet(chunk.text, queryTerms),
        cachedAt,
        provenance: {
          mimeType,
          ...provenance,
        },
      };
      return [match];
    });

    scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return {
      query: trimmedQuery,
      cachedDocuments: records.length,
      searchedChunks: chunks.length,
      matches: scored.slice(0, limit),
    };
  }

  async clear(): Promise<void> {
    await fs.rm(this.rootDirectory, { recursive: true, force: true });
  }

  private recordsDirectory(): string {
    return path.join(this.rootDirectory, "records-v1");
  }

  private recordPath(sourceKey: string): string {
    const digest = createHash("sha256").update(sourceKey, "utf8").digest("hex");
    return path.join(this.recordsDirectory(), `${digest}.json`);
  }

  private async readBySourceKey(sourceKey: string): Promise<CachedDocumentRecord | undefined> {
    try {
      const text = await fs.readFile(this.recordPath(sourceKey), "utf8");
      return parseRecord(JSON.parse(text) as unknown);
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  private async readAll(): Promise<CachedDocumentRecord[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.recordsDirectory())).filter((name) => name.endsWith(".json"));
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }

    const records: CachedDocumentRecord[] = [];
    for (const name of names.sort()) {
      try {
        const text = await fs.readFile(path.join(this.recordsDirectory(), name), "utf8");
        const record = parseRecord(JSON.parse(text) as unknown);
        if (record) records.push(record);
      } catch {
        // The cache is disposable. Ignore an unreadable/corrupt record rather than
        // making the authoritative providers unavailable.
      }
    }
    return records;
  }
}

function parseRecord(value: unknown): CachedDocumentRecord | undefined {
  if (!isRecord(value)) return undefined;
  if (value.schemaVersion !== SCHEMA_VERSION) return undefined;
  if (typeof value.sourceKey !== "string" || typeof value.provider !== "string") return undefined;
  if (typeof value.title !== "string" || typeof value.mimeType !== "string") return undefined;
  if (value.format !== "markdown" && value.format !== "text") return undefined;
  if (typeof value.contentHash !== "string" || typeof value.cachedAt !== "string") return undefined;
  if (typeof value.truncated !== "boolean" || typeof value.text !== "string") return undefined;
  if (!isRecord(value.provenance)) return undefined;

  const provenance = parseProvenance(value.provenance);
  if (!provenance) return undefined;

  return {
    schemaVersion: SCHEMA_VERSION,
    sourceKey: value.sourceKey,
    provider: value.provider,
    title: value.title,
    mimeType: value.mimeType,
    format: value.format,
    contentHash: value.contentHash,
    cachedAt: value.cachedAt,
    truncated: value.truncated,
    provenance,
    text: value.text,
  };
}

function parseProvenance(value: Record<string, unknown>): CachedDocumentRecord["provenance"] | undefined {
  const numericKeys = ["courseId", "moduleId", "sectionId", "sectionNumber"] as const;
  const stringKeys = ["moduleName", "sectionName"] as const;
  for (const key of numericKeys) {
    if (value[key] !== undefined && typeof value[key] !== "number") return undefined;
  }
  for (const key of stringKeys) {
    if (value[key] !== undefined && typeof value[key] !== "string") return undefined;
  }

  return {
    ...(typeof value.courseId === "number" ? { courseId: value.courseId } : {}),
    ...(typeof value.moduleId === "number" ? { moduleId: value.moduleId } : {}),
    ...(typeof value.moduleName === "string" ? { moduleName: value.moduleName } : {}),
    ...(typeof value.sectionId === "number" ? { sectionId: value.sectionId } : {}),
    ...(typeof value.sectionNumber === "number" ? { sectionNumber: value.sectionNumber } : {}),
    ...(typeof value.sectionName === "string" ? { sectionName: value.sectionName } : {}),
  };
}

function chunksForRecord(record: CachedDocumentRecord): SearchChunk[] {
  const rawChunks = splitIntoChunks(record.text);
  const titleTerms = new Set(tokenize(record.title));
  return rawChunks.map((chunk) => {
    const terms = tokenize(chunk.text);
    return {
      record,
      ...(chunk.heading ? { heading: chunk.heading } : {}),
      text: chunk.text,
      terms,
      termCounts: countTerms(terms),
      titleTerms,
      headingTerms: new Set(tokenize(chunk.heading ?? "")),
    };
  });
}

function splitIntoChunks(text: string): Array<{ heading?: string; text: string }> {
  const chunks: Array<{ heading?: string; text: string }> = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let heading: string | undefined;
  let buffer: string[] = [];
  let characters = 0;

  const flush = () => {
    const body = buffer.join("\n").trim();
    if (body) chunks.push({ ...(heading ? { heading } : {}), text: body });
    buffer = [];
    characters = 0;
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (headingMatch?.[1]) {
      flush();
      heading = headingMatch[1].trim();
      continue;
    }

    if (!line.trim() && characters >= TARGET_CHUNK_CHARS) {
      flush();
      continue;
    }

    buffer.push(line);
    characters += line.length + 1;
    if (characters >= MAX_CHUNK_CHARS) flush();
  }
  flush();

  if (chunks.length === 0 && text.trim()) return [{ text: text.trim() }];
  return chunks;
}

function tokenize(value: string): string[] {
  const matches = value.toLocaleLowerCase("en-GB").match(/[\p{L}\p{N}]+/gu) ?? [];
  return matches.filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

function countTerms(terms: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
  return counts;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function normalizeSearchText(value: string): string {
  return value.toLocaleLowerCase("en-GB").replace(/\s+/g, " ").trim();
}

function buildSnippet(value: string, queryTerms: string[]): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  const lower = normalized.toLocaleLowerCase("en-GB");
  let first = -1;
  for (const term of queryTerms) {
    const index = lower.indexOf(term);
    if (index >= 0 && (first < 0 || index < first)) first = index;
  }

  if (normalized.length <= MAX_SNIPPET_CHARS) return normalized;
  const center = first >= 0 ? first : 0;
  const start = Math.max(0, Math.min(center - Math.floor(MAX_SNIPPET_CHARS / 3), normalized.length - MAX_SNIPPET_CHARS));
  const end = Math.min(normalized.length, start + MAX_SNIPPET_CHARS);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end).trim()}${end < normalized.length ? "…" : ""}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}

/** A path from the home folder ("~/..."), or the full path when it is outside it. */
export function homeRelative(target: string, home = os.homedir()): string {
  const relative = path.relative(home, target);
  if (relative === "") return "~";
  if (relative.startsWith("..") || path.isAbsolute(relative)) return target;
  return ["~", ...relative.split(path.sep)].join("/");
}
