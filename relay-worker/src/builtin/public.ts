import { CITATION_STYLES, citableFromPrimo, formatCitation, type CitationStyle } from "../../../src/library/citations.js";
import { StudySpacesService, studySpacesInput } from "../../../src/library/study-spaces.js";
import { searchSyracuse } from "../../../src/library/syracuse.js";
import { DiscoveryProvider } from "../../../src/providers/discovery.js";
import { TalisProvider } from "../../../src/providers/talis.js";
import type { WorkerProfile } from "./profiles.js";
import type { ToolText } from "./moodle.js";

/**
 * Public, no-sign-in modules (reading lists, repository records, library
 * search). Talis and Discovery reuse the local server's own tool handlers by
 * registering them on a collector; Primo is called directly because the local
 * server reaches it through a Python helper the Worker cannot run.
 */

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }>;
type Collected = { schema: { parse: (value: unknown) => unknown }; handler: Handler };

class ToolCollector {
  readonly tools = new Map<string, Collected>();
  registerTool(name: string, config: { inputSchema: { parse: (value: unknown) => unknown } }, handler: Handler): void {
    this.tools.set(name, { schema: config.inputSchema, handler });
  }
}

function collect(profile: WorkerProfile): ToolCollector {
  const collector = new ToolCollector();
  if (profile.readingListsUrl && profile.modules.includes("readinglists")) {
    new TalisProvider(profile.readingListsUrl).register(collector as never);
  }
  if (profile.discoveryUrl && profile.modules.includes("discovery")) {
    new DiscoveryProvider(profile.discoveryUrl).register(collector as never);
  }
  return collector;
}

export const PUBLIC_TOOLS = new Set(["reading_list_for_module", "reading_list_items", "ucl_discovery_record", "library_search", "library_record", "library_suggest", "library_cite", "study_spaces"]);

export async function runPublicTool(profile: WorkerProfile, tool: string, args: Record<string, unknown>): Promise<ToolText | null> {
  if (tool === "study_spaces") {
    if (!profile.studySpaces || !profile.modules.includes("studyspaces")) return null;
    try {
      const value = await new StudySpacesService(profile.studySpaces, {
        timeZone: profile.timeZone ?? "UTC",
        userAgent: UA,
        // Workers Free: 50 outside requests per call. A computer has no cap.
        maxGroupsPerCall: 4,
        maxPages: 3,
      }).run(studySpacesInput.parse(args));
      return { ok: true, text: JSON.stringify(value, null, 2) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (tool === "library_search" || tool === "library_record" || tool === "library_suggest" || tool === "library_cite") {
    const library = profile.modules.includes("library") ? profile.library : undefined;
    if (!library) return null;
    if ((library.type ?? "primo") === "primo") {
      if (tool === "library_search") return await primoSearch(library, args);
      if (tool === "library_record") return await primoRecord(library, String(args.recordId));
      if (tool === "library_suggest") return await primoSuggest(library, String(args.query ?? ""));
      return await primoCite(library, args);
    }
    if (library.type === "syracuse" && tool === "library_search") return await syracuseSearch(library.baseUrl, args);
    return null;
  }
  const found = collect(profile).tools.get(tool);
  if (!found) return null;
  const result = await found.handler(found.schema.parse(args) as Record<string, unknown>);
  const text = result.content.map((item) => item.text ?? "").join("\n");
  return result.isError ? { ok: false, error: text } : { ok: true, text };
}

const UA = "Unicosm/0.1 (personal study assistant)";
type Library = NonNullable<WorkerProfile["library"]>;

function institution(vid: string): string {
  return vid.split(":")[0] ?? vid;
}

const first = (value: unknown): string | undefined => (Array.isArray(value) ? (value[0] as string | undefined) : undefined);

function summarise(doc: { pnx?: Record<string, Record<string, unknown>>; delivery?: Record<string, unknown> }) {
  const display = doc.pnx?.display ?? {};
  const addata = doc.pnx?.addata ?? {};
  const best = (doc.delivery?.bestlocation ?? null) as Record<string, unknown> | null;
  return {
    recordId: first(doc.pnx?.control?.recordid),
    title: first(display.title),
    creators: (display.creator as string[] | undefined) ?? (display.contributor as string[] | undefined),
    type: first(display.type),
    date: first(display.creationdate) ?? first(addata.date),
    publisher: first(display.publisher),
    isbn: (addata.isbn as string[] | undefined)?.slice(0, 3),
    availability: (doc.delivery?.availability as string[] | undefined)?.[0],
    location: best ? { library: best.mainLocation, shelf: best.subLocation, callNumber: best.callNumber, status: best.availabilityStatus } : undefined,
  };
}

async function primoGet(url: URL): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`the library catalogue answered HTTP ${response.status}`);
  return await response.json();
}

async function primoSearch(library: Library, args: Record<string, unknown>): Promise<ToolText> {
  if (!library.vid) return { ok: false, error: "The library profile has no Primo view ID (vid)." };
  const url = new URL(`${library.baseUrl.replace(/\/+$/, "")}/pnxs`);
  const field = (args.field as string) ?? "any";
  url.searchParams.set("q", `${field},contains,${String(args.query).replace(/,/g, " ")}`);
  url.searchParams.set("vid", library.vid);
  url.searchParams.set("inst", institution(library.vid));
  url.searchParams.set("tab", library.tab ?? "Everything");
  url.searchParams.set("scope", library.scope ?? "MyInst_and_CI");
  url.searchParams.set("limit", String(args.limit ?? 10));
  url.searchParams.set("offset", String(args.offset ?? 0));
  url.searchParams.set("lang", "en");
  if (args.sortBy && args.sortBy !== "rank") url.searchParams.set("sort", String(args.sortBy));
  const facets: string[] = [];
  if (args.resourceType) facets.push(`facet_rtype,include,${String(args.resourceType)}`);
  if (args.peerReviewed) facets.push("facet_tlevel,include,peer_reviewed");
  if (facets.length) url.searchParams.set("multiFacets", facets.join("|,|"));
  if (args.dateFrom || args.dateTo) url.searchParams.set("qInclude", `facet_searchcreationdate,exact,[${args.dateFrom ?? "0000"} TO ${args.dateTo ?? "9999"}]`);
  try {
    const data = (await primoGet(url)) as { info?: { total?: number }; docs?: Array<Parameters<typeof summarise>[0]> };
    return { ok: true, text: JSON.stringify({ catalogue: library.institutionName ?? "library", total: data.info?.total ?? 0, results: (data.docs ?? []).map(summarise) }, null, 2) };
  } catch (error) {
    return { ok: false, error: `Library search failed: ${(error as Error).message}` };
  }
}

async function primoRecord(library: Library, recordId: string): Promise<ToolText> {
  if (!library.vid) return { ok: false, error: "The library profile has no Primo view ID (vid)." };
  const url = new URL(`${library.baseUrl.replace(/\/+$/, "")}/pnxs/L/${encodeURIComponent(recordId)}`);
  url.searchParams.set("vid", library.vid);
  url.searchParams.set("lang", "en");
  url.searchParams.set("search_scope", library.scope ?? "MyInst_and_CI");
  url.searchParams.set("adaptor", "Local Search Engine");
  try {
    const doc = (await primoGet(url)) as Parameters<typeof summarise>[0];
    const display = doc.pnx?.display ?? {};
    return { ok: true, text: JSON.stringify({ ...summarise(doc), subjects: display.subject, description: first(display.description)?.slice(0, 2000), edition: first(display.edition), format: first(display.format) }, null, 2) };
  } catch (error) {
    return { ok: false, error: `Library record lookup failed: ${(error as Error).message}` };
  }
}

async function syracuseSearch(baseUrl: string, args: Record<string, unknown>): Promise<ToolText> {
  try {
    const result = await searchSyracuse({
      baseUrl,
      query: String(args.query),
      limit: Number(args.limit ?? 10),
      page: Math.floor(Number(args.offset ?? 0) / Number(args.limit ?? 10)),
      fetchImpl: (input, init) => fetch(input, init),
      userAgent: UA,
    });
    return { ok: true, text: JSON.stringify(result, null, 2) };
  } catch (error) {
    return { ok: false, error: `Library search failed: ${(error as Error).message}` };
  }
}

async function primoSuggest(library: Library, query: string): Promise<ToolText> {
  if (!library.vid) return { ok: false, error: "The library profile has no Primo view ID (vid)." };
  if (!query.trim()) return { ok: false, error: "Give a partial search term." };
  const url = new URL(`${library.baseUrl.replace(/\/+$/, "")}/suggest`);
  url.searchParams.set("vid", library.vid);
  url.searchParams.set("q", query);
  url.searchParams.set("lang", "en");
  try {
    const data = (await primoGet(url)) as { response?: { docs?: Array<{ text?: string }> } };
    const suggestions = (data.response?.docs ?? []).map((doc) => doc.text).filter((text): text is string => Boolean(text));
    if (!suggestions.length) return { ok: true, text: `No suggestions found for "${query}".` };
    return { ok: true, text: [`Suggestions for "${query}":`, "", ...suggestions.map((s) => `  - ${s}`)].join("\n") };
  } catch (error) {
    return { ok: false, error: `Getting suggestions failed: ${(error as Error).message}` };
  }
}

const MAX_WORKER_CITATIONS = 40;

/** Citations in the same styles and wording as the local connector's Primo helper (see src/library/citations.ts). */
async function primoCite(library: Library, args: Record<string, unknown>): Promise<ToolText> {
  if (!library.vid) return { ok: false, error: "The library profile has no Primo view ID (vid)." };
  const asked = Array.isArray(args.recordIds) ? [...new Set(args.recordIds.map(String).filter(Boolean))] : [];
  // Workers Free allows 50 outside requests per call (redirects count too): keep headroom.
  const ids = asked.slice(0, MAX_WORKER_CITATIONS);
  if (!ids.length) return { ok: false, error: "Give one or more record IDs from library_search." };
  const style = (CITATION_STYLES as readonly string[]).includes(String(args.style ?? "apa7")) ? (String(args.style ?? "apa7") as CitationStyle) : null;
  if (!style) return { ok: false, error: `Invalid citation style "${String(args.style)}". Use one of: ${[...CITATION_STYLES].sort().join(", ")}` };
  const citations: string[] = [];
  const missing: string[] = [];
  const failed: string[] = [];
  // One lookup per record, a few at a time.
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5);
    const docs = await Promise.all(batch.map(async (id) => {
      const url = new URL(`${library.baseUrl.replace(/\/+$/, "")}/pnxs/L/${encodeURIComponent(id)}`);
      url.searchParams.set("vid", library.vid!);
      url.searchParams.set("lang", "en");
      url.searchParams.set("search_scope", library.scope ?? "MyInst_and_CI");
      url.searchParams.set("adaptor", "Local Search Engine");
      try {
        return (await primoGet(url)) as { pnx?: Record<string, Record<string, unknown>> };
      } catch {
        return "failed" as const;
      }
    }));
    docs.forEach((doc, index) => {
      if (doc === "failed") failed.push(batch[index]!);
      else if (doc?.pnx) citations.push(formatCitation(citableFromPrimo(doc), style));
      else missing.push(batch[index]!);
    });
  }
  const extra = [
    ...(missing.length ? [`(Not found: ${missing.join(", ")})`] : []),
    ...(failed.length ? [`(Couldn't reach the library catalogue for: ${failed.join(", ")}; try these again)`] : []),
    ...(asked.length > ids.length ? [`(Only the first ${ids.length} records were cited in one go; ask again for: ${asked.slice(ids.length).join(", ")})`] : []),
  ];
  if (!citations.length) return { ok: false, error: failed.length ? `Couldn't reach the library catalogue. ${extra.join(" ")}` : "No records found for the provided IDs." };
  const note = "-- Note: verify citations before submission. Automated formatting may not cover all edge cases.";
  return { ok: true, text: [...citations, ...extra, note].join("\n\n") };
}
