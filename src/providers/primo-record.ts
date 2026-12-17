import { describeRequestError } from "./request-errors.js";

/**
 * Direct Primo VE record lookup.
 *
 * The pinned upstream primo-mcp-server looks a record up by searching
 * `any,contains,<recordId>`. Primo does not index the `alma…` record ID of
 * local catalogue records, so every print or local e-book record returned by
 * library_search came back "not found". The public record endpoint
 * `/pnxs/{L|PC}/{recordId}` returns the record directly, together with the
 * live holdings (library, shelf location, call number, availability) that the
 * search-based lookup never exposed.
 */

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RECORD_BYTES = 2_000_000;
const MAX_DESCRIPTION_CHARS = 1_500;

export type PrimoContext = "L" | "PC";

export interface PrimoHolding {
  library: string;
  location: string;
  callNumber: string;
  status: string;
}

export interface PrimoRecordDetail {
  recordId: string;
  title: string;
  creators: string[];
  year: string;
  edition: string[];
  type: string;
  publisher: string;
  language: string;
  isbn: string[];
  doi: string;
  subjects: string[];
  description: string;
  availability: {
    summary: string;
    statuses: string[];
    print: PrimoHolding[];
    online: boolean;
  };
  exploreUrl: string;
}

export interface PrimoRecordLookup {
  baseUrl: string;
  vid: string;
  recordId: string;
  fetch?: typeof globalThis.fetch;
}

/** Primo Central (CDI) records live in context PC; everything else is local (L). */
export function primoRecordContext(recordId: string): PrimoContext {
  return recordId.startsWith("cdi_") ? "PC" : "L";
}

export function primoRecordUrl(baseUrl: string, vid: string, recordId: string): URL {
  const id = recordId.trim();
  const url = new URL(
    `pnxs/${primoRecordContext(id)}/${encodeURIComponent(id)}`,
    `${baseUrl.replace(/\/+$/, "")}/`,
  );
  url.searchParams.set("vid", vid);
  url.searchParams.set("lang", "en");
  return url;
}

/** Student-facing UCL Explore page for the record. */
export function primoExploreUrl(baseUrl: string, vid: string, recordId: string): string {
  const url = new URL("/discovery/fulldisplay", new URL(baseUrl).origin);
  url.searchParams.set("docid", recordId);
  url.searchParams.set("context", primoRecordContext(recordId));
  url.searchParams.set("vid", vid);
  return url.toString();
}

/**
 * The upstream server resolves IDs by full-text search. Alma record IDs are
 * only findable by their numeric MMS ID, so strip the `alma` prefix before
 * forwarding (used by library_cite).
 */
export function upstreamSearchableRecordId(recordId: string): string {
  const match = /^alma(\d+)$/.exec(recordId.trim());
  return match ? match[1]! : recordId;
}

export async function fetchPrimoRecord(lookup: PrimoRecordLookup): Promise<PrimoRecordDetail | undefined> {
  const fetchImpl = lookup.fetch ?? globalThis.fetch;
  const url = primoRecordUrl(lookup.baseUrl, lookup.vid, lookup.recordId);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "Unicosm/0.1" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: "follow",
    });
  } catch (error) {
    throw new Error(`UCL Explore request failed: ${describeRequestError(error)}`);
  }
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`UCL Explore returned HTTP ${response.status}.`);

  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_RECORD_BYTES) throw new Error("UCL Explore record exceeds the size limit.");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("UCL Explore returned a non-JSON record response.");
  }
  return parsePrimoRecord(data, lookup.baseUrl, lookup.vid);
}

/** Parse a `/pnxs/{context}/{id}` response. An unknown ID yields an empty search shape (no `pnx`). */
export function parsePrimoRecord(data: unknown, baseUrl: string, vid: string): PrimoRecordDetail | undefined {
  if (!isRecord(data) || !isRecord(data.pnx)) return undefined;
  const pnx = data.pnx;
  const display = recordAt(pnx, "display");
  const control = recordAt(pnx, "control");
  const addata = recordAt(pnx, "addata");
  const delivery = isRecord(data.delivery) ? data.delivery : {};

  const recordId = first(control.recordid);
  if (!recordId) return undefined;

  const creators = unique(
    [...list(display.creator), ...list(display.contributor)]
      .flatMap((value) => stripSubfields(value).split(";"))
      .map(cleanName)
      .filter(Boolean),
  );

  const doi = first(addata.doi)
    || list(display.identifier).map((value) => /DOI:\s*(\S+)/i.exec(value)?.[1] ?? "").find(Boolean)
    || "";

  const statuses = list(delivery.availability);
  const print = items(delivery.holding)
    .filter(isRecord)
    .map((holding) => ({
      library: text(holding.mainLocation),
      location: text(holding.subLocation),
      callNumber: text(holding.callNumber),
      status: text(holding.availabilityStatus),
    }))
    .filter((holding) => holding.library || holding.location || holding.callNumber);
  const categories = list(delivery.deliveryCategory);
  const online = categories.some((category) => /^Alma-[ED]$/i.test(category))
    || statuses.some((status) => status.startsWith("fulltext"));

  return {
    recordId,
    title: stripSubfields(first(display.title)),
    creators,
    year: (first(display.creationdate) || first(addata.date)).replace(/[[\]]/g, "").trim(),
    edition: list(display.edition).map(stripSubfields).filter(Boolean),
    type: first(display.type),
    publisher: stripSubfields(first(display.publisher)),
    language: first(display.language),
    isbn: unique(list(addata.isbn)),
    doi,
    subjects: unique(list(display.subject).flatMap((value) => stripSubfields(value).split(";")).map((s) => s.trim()).filter(Boolean)),
    description: truncate(stripSubfields(first(display.description) || first(addata.abstract)), MAX_DESCRIPTION_CHARS),
    availability: { summary: availabilitySummary(statuses, print, online), statuses, print, online },
    exploreUrl: primoExploreUrl(baseUrl, vid, recordId),
  };
}

function availabilitySummary(statuses: string[], print: PrimoHolding[], online: boolean): string {
  const parts: string[] = [];
  if (print.length > 0) {
    const available = print.filter((holding) => holding.status === "available");
    parts.push(available.length > 0
      ? `Print copy on the shelf at ${unique(available.map((holding) => holding.library || holding.location)).join(", ")}`
      : `Print copies held (${unique(print.map((holding) => holding.status || "status unknown")).join(", ")}); check UCL Explore for loans and requests`);
  } else if (statuses.includes("available_in_library")) {
    parts.push("Print copy available in the library");
  } else if (statuses.some((status) => status.startsWith("unavailable") || status === "check_holdings")) {
    parts.push("Print copies not currently available; check UCL Explore");
  }
  if (online) parts.push("Online access available");
  if (parts.length === 0) parts.push("No print holdings or online access listed");
  return parts.join(". ") + ".";
}

/** Primo display values carry MARC-style `$$Q…` subfields; keep the display part only. */
function stripSubfields(value: string): string {
  return value.split("$$")[0]!.trim();
}

function cleanName(value: string): string {
  return value
    .trim()
    .replace(/,?\s*\b(?:author|editor|contributor|translator|illustrator|compiler)\.?$/i, "")
    .replace(/[,.]\s*$/, "")
    .trim();
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max).trimEnd()}...` : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordAt(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const child = value[key];
  return isRecord(child) ? child : {};
}

function items(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Primo fields may be a string, a list of strings, or missing. */
function list(value: unknown): string[] {
  return items(value).filter((item): item is string => typeof item === "string").map((item) => item.trim());
}

function first(value: unknown): string {
  return list(value)[0] ?? "";
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
