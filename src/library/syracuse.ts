/**
 * Archimed Syracuse library catalogues (common at French schools).
 *
 * Syracuse portal pages sit behind a JavaScript browser check, but the
 * portal's own search service, POST <baseUrl>/Portal/Recherche/Search.svc/Search,
 * answers JSON directly. This module calls only that service.
 *
 * Pure and runtime-agnostic: no Node or MCP imports, and the caller passes
 * `fetch`, so the same code runs in the Node connector and in a Cloudflare
 * Worker.
 *
 * Response shape (Syracuse abbreviations), as seen on a live catalogue:
 *   { success, errors, message, d: {
 *       Results: [{ Resource: { RscId, RscBase, Ttl, Crtr, Dt, Pbls, Desc, Type,
 *                               Frmt, Subj, Id ("isbn:..." or "title:..."), ... },
 *                   FriendlyUrl, PrimaryDocs: [{ Label, Link }], ... }],
 *       SearchInfo: { NBResults, Page, PageMax, PageSizeResult, ... },
 *       Query: { Page, ResultSize, ... },          // what the server actually used
 *       FacetCollectionList: [{ FacetLabel, FacetList: [{ Label, DisplayLabel?, Count }] }] } }
 * `Page` is 0-based. The server only accepts its own page sizes
 * (SearchInfo.PageSizeResult, typically 5, 10, 25, 50) and silently uses its
 * default (10) for any other size, so paging follows the echoed Query.
 */

export const SYRACUSE_SEARCH_PATH = "/Portal/Recherche/Search.svc/Search";
export const SYRACUSE_DEFAULT_USER_AGENT = "Unicosm/0.1 (personal study assistant)";
export const SYRACUSE_MAX_LIMIT = 50;
/** Page sizes Syracuse portals offer by default. */
export const SYRACUSE_PAGE_SIZES = [5, 10, 25, 50] as const;

const MAX_DESCRIPTION_CHARS = 500;
const MAX_TITLE_CHARS = 300;
const MAX_FIELD_CHARS = 200;
const MAX_CREATORS = 10;
const MAX_LINKS = 3;
const MAX_FACETS = 10;
const MAX_FACET_VALUES = 8;
const MAX_RESPONSE_CHARS = 5_000_000;
const MAX_REQUESTS = 3;
const DEFAULT_TIMEOUT_MS = 20_000;

export interface SyracuseRecord {
  /** `<RscBase>:<RscId>`, e.g. "SYRACUSE:10908". */
  id: string;
  title: string;
  creators: string[];
  date?: string;
  publisher?: string;
  isbn?: string;
  /** The catalogue's own label, e.g. "Livre", "Vidéo". */
  type?: string;
  /** Syracuse format code, e.g. MONO (print book), MONE (e-book), AUVI (audiovisual). */
  format?: string;
  subjects?: string;
  description?: string;
  /** The record's page in the catalogue. */
  url: string;
  /** Online-access links the catalogue shows for the record (e.g. an e-book platform). */
  links?: Array<{ label: string; url: string }>;
}

export interface SyracuseFacet {
  label: string;
  values: Array<{ label: string; count: number }>;
}

export interface SyracuseSearchResult {
  total: number;
  results: SyracuseRecord[];
  facets?: SyracuseFacet[];
}

/** One parsed response page, with the paging the server actually used. */
export interface SyracusePage extends SyracuseSearchResult {
  page?: number;
  pageSize?: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SyracuseSearchOptions {
  /** Catalogue address, e.g. "https://library.example.edu" (https only). */
  baseUrl: string;
  query: string;
  /** Results per page, 1-50. Default 10. */
  limit?: number;
  /** 0-based page, in pages of `limit`. Default 0. */
  page?: number;
  fetchImpl: FetchLike;
  userAgent?: string;
  signal?: AbortSignal;
}

export function syracuseSearchUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Syracuse catalogue address is not a valid URL.");
  }
  if (url.protocol !== "https:") throw new Error("Syracuse catalogue address must use https://.");
  if (url.search || url.hash) throw new Error("Syracuse catalogue address must not contain a query or fragment.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}${SYRACUSE_SEARCH_PATH}`;
}

export function syracuseSearchBody(query: string, page: number, pageSize: number): string {
  return JSON.stringify({
    query: {
      QueryString: query,
      ResultSize: pageSize,
      Page: page,
      ScenarioCode: "DEFAULT",
      FacetFilter: "{}",
      ForceSearch: true,
    },
  });
}

/** Parse one search-service response. Throws if the service reported a failure. */
export function parseSyracuseSearch(json: unknown, baseUrl: string): SyracusePage {
  const root = asObject(json);
  if (!root) throw new Error("Syracuse search returned an unexpected response.");
  if (root.success === false) {
    const message = text(root.message, MAX_FIELD_CHARS) ?? errorList(root.errors) ?? "no reason given";
    throw new Error(`Syracuse search failed: ${message}`);
  }
  const d = asObject(root.d);
  if (!d) throw new Error("Syracuse search returned no result data.");

  const searchInfo = asObject(d.SearchInfo);
  const echoed = asObject(d.Query);
  const rawResults = Array.isArray(d.Results) ? d.Results : [];
  const results = rawResults.map((item) => parseRecord(item, baseUrl)).filter((item): item is SyracuseRecord => item !== undefined);
  const total = integer(searchInfo?.NBResults) ?? results.length;
  const page = integer(echoed?.Page) ?? integer(searchInfo?.Page);
  const pageSize = integer(echoed?.ResultSize);

  return {
    total,
    results,
    facets: parseFacets(d.FacetCollectionList),
    ...(page !== undefined ? { page } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
  };
}

/** Search the catalogue. `page` is 0-based in pages of `limit`. */
export async function searchSyracuse(options: SyracuseSearchOptions): Promise<SyracuseSearchResult> {
  const query = options.query.trim();
  if (!query) throw new Error("Search query is empty.");
  const limit = clampInt(options.limit ?? 10, 1, SYRACUSE_MAX_LIMIT);
  const page = clampInt(options.page ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const url = syracuseSearchUrl(options.baseUrl);
  const start = page * limit;
  const end = start + limit;

  let pageSize = choosePageSize(start, limit);
  let next = start;
  let total = 0;
  let facets: SyracuseFacet[] | undefined;
  const results: SyracuseRecord[] = [];

  for (let request = 0; request < MAX_REQUESTS && next < end; request += 1) {
    const wanted = Math.floor(next / pageSize);
    const parsed = await fetchPage(options, url, query, wanted, pageSize);
    total = parsed.total;
    facets ??= parsed.facets;
    // Follow what the server actually used: it ignores page sizes it doesn't offer.
    const usedSize = parsed.pageSize ?? pageSize;
    const usedPage = parsed.page ?? wanted;
    const first = usedPage * usedSize;
    const before = next;
    parsed.results.forEach((record, index) => {
      const position = first + index;
      if (position >= next && position < end) {
        results.push(record);
        next = position + 1;
      }
    });
    if (next >= total || parsed.results.length === 0) break;
    if (next === before) {
      if (usedSize === pageSize) break;
      pageSize = usedSize;
    }
  }

  return { total, results, ...(facets && facets.length ? { facets } : {}) };
}

async function fetchPage(options: SyracuseSearchOptions, url: string, query: string, page: number, pageSize: number): Promise<SyracusePage> {
  const signal = options.signal ?? (typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(DEFAULT_TIMEOUT_MS) : undefined);
  const response = await options.fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Accept: "application/json",
      "User-Agent": options.userAgent ?? SYRACUSE_DEFAULT_USER_AGENT,
    },
    body: syracuseSearchBody(query, page, pageSize),
    redirect: "manual",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const browserCheck = /V[ée]rification de votre navigateur|Syracuse/i.test(body.slice(0, 20_000));
    throw new Error(`Syracuse search returned HTTP ${response.status}${browserCheck && response.status === 403 ? " (the catalogue's browser check answered instead of its search service)" : ""}.`);
  }
  const length = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_RESPONSE_CHARS) throw new Error("Syracuse search response is too large.");
  const body = await response.text();
  if (body.length > MAX_RESPONSE_CHARS) throw new Error("Syracuse search response is too large.");
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error("Syracuse search did not return JSON.");
  }
  return parseSyracuseSearch(json, options.baseUrl);
}

/** The smallest offered page size whose one page holds the whole window, else the largest. */
export function choosePageSize(start: number, limit: number): number {
  for (const size of SYRACUSE_PAGE_SIZES) {
    if (size >= limit && Math.floor(start / size) === Math.floor((start + limit - 1) / size)) return size;
  }
  return SYRACUSE_MAX_LIMIT;
}

function parseRecord(value: unknown, baseUrl: string): SyracuseRecord | undefined {
  const item = asObject(value);
  const resource = asObject(item?.Resource);
  if (!item || !resource) return undefined;
  const rscId = text(resource.RscId, 64) ?? (integer(resource.RscId)?.toString());
  const rscBase = text(resource.RscBase, 64) ?? "SYRACUSE";
  const title = text(resource.Ttl, MAX_TITLE_CHARS);
  if (!rscId || !title) return undefined;

  const creators = (text(resource.Crtr, 2_000) ?? "")
    .split(";")
    .map((name) => name.trim())
    .filter(Boolean)
    .slice(0, MAX_CREATORS);
  const identifier = text(resource.Id, MAX_FIELD_CHARS);
  const isbn = identifier?.toLowerCase().startsWith("isbn:") ? identifier.slice(5).trim() : undefined;
  const description = text(resource.Desc, MAX_DESCRIPTION_CHARS);
  const links = parseLinks(item.PrimaryDocs);

  const record: SyracuseRecord = {
    id: `${rscBase}:${rscId}`,
    title,
    creators,
    url: recordUrl(item.FriendlyUrl, baseUrl, rscBase, rscId),
  };
  const date = text(resource.Dt, 64);
  const publisher = text(resource.Pbls, MAX_FIELD_CHARS);
  const type = text(resource.Type, 64);
  const format = text(resource.Frmt, 32);
  const subjects = text(resource.Subj, MAX_FIELD_CHARS);
  if (date) record.date = date;
  if (publisher) record.publisher = publisher;
  if (isbn) record.isbn = isbn;
  if (type) record.type = type;
  if (format) record.format = format;
  if (subjects) record.subjects = subjects;
  if (description) record.description = description;
  if (links.length) record.links = links;
  return record;
}

/** The catalogue's own record page; only same-host https addresses are passed through. */
function recordUrl(friendly: unknown, baseUrl: string, rscBase: string, rscId: string): string {
  const base = new URL(baseUrl);
  if (typeof friendly === "string") {
    try {
      const url = new URL(friendly, base);
      if (url.protocol === "https:" && url.hostname === base.hostname) return url.toString();
    } catch {
      // fall through to the constructed address
    }
  }
  const prefix = `${base.origin}${base.pathname.replace(/\/+$/, "")}`;
  return `${prefix}/Default/doc/${encodeURIComponent(rscBase)}/${encodeURIComponent(rscId)}`;
}

function parseLinks(value: unknown): Array<{ label: string; url: string }> {
  if (!Array.isArray(value)) return [];
  const links: Array<{ label: string; url: string }> = [];
  for (const entry of value) {
    const doc = asObject(entry);
    const href = typeof doc?.Link === "string" ? doc.Link.trim() : "";
    if (!/^https:\/\//i.test(href) || href.length > 1_000) continue;
    links.push({ label: text(doc?.Label, 100) ?? "Online access", url: href });
    if (links.length >= MAX_LINKS) break;
  }
  return links;
}

function parseFacets(value: unknown): SyracuseFacet[] {
  if (!Array.isArray(value)) return [];
  const facets: SyracuseFacet[] = [];
  for (const entry of value) {
    const facet = asObject(entry);
    const label = text(facet?.FacetLabel, 100);
    if (!facet || !label || !Array.isArray(facet.FacetList)) continue;
    const values = facet.FacetList
      .map((raw) => {
        const item = asObject(raw);
        const valueLabel = text(item?.DisplayLabel, 100) ?? text(item?.Label, 100);
        const count = integer(item?.Count);
        return valueLabel && count !== undefined ? { label: valueLabel, count } : undefined;
      })
      .filter((item): item is { label: string; count: number } => item !== undefined)
      .slice(0, MAX_FACET_VALUES);
    if (values.length) facets.push({ label, values });
    if (facets.length >= MAX_FACETS) break;
  }
  return facets;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function integer(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d{1,15}$/.test(value)) return Number(value);
  return undefined;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function errorList(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return text(value.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).join("; "), MAX_FIELD_CHARS);
}

/** Plain text from a provider field: tags removed, entities decoded, whitespace collapsed, capped. */
export function cleanText(value: string, maxChars: number): string {
  const plain = decodeEntities(value.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > maxChars ? `${plain.slice(0, maxChars - 1).trimEnd()}…` : plain;
}

function text(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = cleanText(value, maxChars);
  return cleaned || undefined;
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return named[body.toLowerCase()] ?? entity;
  });
}
