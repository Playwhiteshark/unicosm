import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { describeRequestError } from "./request-errors.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_TEXT_BYTES = 1_000_000;

export function normalizeModuleCode(moduleCode: string): string {
  const normalized = moduleCode.trim().toLowerCase();
  if (!/^[a-z0-9_-]+$/.test(normalized)) {
    throw new Error("Module code may contain only letters, numbers, hyphens and underscores.");
  }
  return normalized;
}

export function moduleListsUrl(baseUrl: string, moduleCode: string, periodSlug?: string): URL {
  const code = normalizeModuleCode(moduleCode);
  const base = new URL(`${baseUrl.replace(/\/+$/, "")}/`);
  const suffix = periodSlug?.trim()
    ? `/lists/${encodeURIComponent(periodSlug.trim())}.json`
    : "/lists.json";
  return new URL(`modules/${encodeURIComponent(code)}${suffix}`, base);
}

/**
 * Hosts that name the same UCL Talis tenant. Talis returns list URIs on the
 * readinglists.ucl.ac.uk vanity host, whose HTTPS endpoint no longer completes
 * a TLS handshake, and Moodle links lists as rl.talis.com/3/ucl/lists/<id>.
 * All of them are rewritten onto the configured base host before fetching.
 */
const UCL_TALIS_ALIASES = new Set(["readinglists.ucl.ac.uk", "ucl.rl.talis.com"]);

export function listExportUrl(baseUrl: string, listUrl: string, format: "csv" | "ris" = "csv"): URL {
  const base = new URL(`${baseUrl.replace(/\/+$/, "")}/`);
  const url = new URL(listUrl, base);
  const host = url.hostname.toLowerCase();

  let pathname = url.pathname;
  if (host === "rl.talis.com" && /^\/3\/ucl\/lists\//i.test(pathname)) {
    pathname = pathname.replace(/^\/3\/ucl/i, "");
  } else if (host !== base.hostname && !UCL_TALIS_ALIASES.has(host)) {
    throw new Error(`Refusing non-UCL ReadingLists host: ${url.hostname}`);
  }
  if (!/^\/lists\/[A-Za-z0-9-]+(?:\.(?:html|json|rdf|csv|ris))?$/i.test(pathname)) {
    throw new Error("Reading list URL must point to /lists/<id>.");
  }

  const out = new URL(base.toString());
  out.pathname = pathname.replace(/\.(?:html|json|rdf|csv|ris)$/i, "") + `.${format}`;
  return out;
}

export interface ModuleReadingList {
  title: string;
  url: string;
  timePeriod?: string;
  timePeriodSlug?: string;
  timePeriodActive?: boolean;
  lastPublished?: string;
}

const RDF = {
  usesList: "http://purl.org/vocab/resourcelist/schema#usesList",
  name: "http://rdfs.org/sioc/spec/name",
  lastPublished: "http://purl.org/vocab/resourcelist/schema#lastPublished",
  hasTimePeriod: "http://lists.talis.com/schema/temp#hasTimePeriod",
  title: "http://purl.org/dc/terms/title",
  slug: "http://lists.talis.com/schema/temp#slug",
  active: "http://lists.talis.com/schema/temp#active",
} as const;

type RdfObject = { type?: unknown; value?: unknown };
type RdfGraph = Record<string, Record<string, RdfObject[]>>;

/**
 * Parse Talis' module lists response. Older tenants return a flat
 * {listUri: title} map; UCL now returns an RDF/JSON graph for the module, its
 * lists and their time periods. List URLs are normalised onto the base host.
 */
export function parseModuleLists(baseUrl: string, data: unknown): ModuleReadingList[] | undefined {
  if (isStringMap(data)) {
    return Object.entries(data).map(([url, title]) => ({ title: title.trim(), url: canonicalListUrl(baseUrl, url) }));
  }
  if (!isRdfGraph(data)) return undefined;

  const listUris = new Set<string>();
  for (const node of Object.values(data)) {
    for (const object of node[RDF.usesList] ?? []) {
      if (typeof object.value === "string") listUris.add(object.value);
    }
  }
  // Some responses may omit the module node; fall back to any /lists/<id> subject.
  if (listUris.size === 0) {
    for (const subject of Object.keys(data)) if (/\/lists\/[A-Za-z0-9-]+$/.test(subject)) listUris.add(subject);
  }

  const lists: ModuleReadingList[] = [];
  for (const uri of listUris) {
    const node = data[uri] ?? {};
    const periodUri = literal(node[RDF.hasTimePeriod]);
    const period = periodUri ? data[periodUri] : undefined;
    const active = literal(period?.[RDF.active]);
    const timePeriod = literal(period?.[RDF.title]);
    const timePeriodSlug = literal(period?.[RDF.slug]);
    const lastPublished = literal(node[RDF.lastPublished]);
    lists.push({
      title: (literal(node[RDF.name]) ?? "Reading list").trim(),
      url: canonicalListUrl(baseUrl, uri),
      ...(timePeriod !== undefined ? { timePeriod } : {}),
      ...(timePeriodSlug !== undefined ? { timePeriodSlug } : {}),
      ...(active !== undefined ? { timePeriodActive: active === "true" } : {}),
      ...(lastPublished !== undefined ? { lastPublished } : {}),
    });
  }
  // Current-year lists first, then most recently published.
  return lists.sort((a, b) =>
    Number(b.timePeriodActive ?? false) - Number(a.timePeriodActive ?? false)
    || (b.lastPublished ?? "").localeCompare(a.lastPublished ?? ""));
}

function canonicalListUrl(baseUrl: string, uri: string): string {
  try {
    return listExportUrl(baseUrl, uri, "csv").toString().replace(/\.csv$/, "");
  } catch {
    return uri;
  }
}

function literal(objects: RdfObject[] | undefined): string | undefined {
  const value = objects?.[0]?.value;
  return typeof value === "string" ? value : undefined;
}

function isRdfGraph(value: unknown): value is RdfGraph {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.values(value).every((node) => typeof node === "object" && node !== null && !Array.isArray(node)
      && Object.values(node).every(Array.isArray));
}

export class TalisProvider {
  constructor(private readonly baseUrl: string) {}

  register(server: McpServer): void {
    server.registerTool(
      "reading_list_for_module",
      {
        title: "Find UCL reading list",
        description: "Find published ReadingLists@UCL lists linked to a module code using Talis Aspire's public list-linking API.",
        inputSchema: z.object({
          moduleCode: z.string().min(1),
          periodSlug: z.string().min(1).optional().describe("Optional exact Talis time-period slug, for example academic-year-202627 (returned as timePeriodSlug)."),
        }),
        annotations: READ_ONLY,
      },
      async ({ moduleCode, periodSlug }) => {
        try {
          const url = moduleListsUrl(this.baseUrl, moduleCode, periodSlug);
          const response = await fetch(url, {
            headers: { Accept: "application/json", "User-Agent": "UCL-Study-Connector/0.1" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });

          if (response.status === 404) {
            return { content: [{ type: "text" as const, text: `No published reading list was found for ${moduleCode}.` }] };
          }
          if (!response.ok) {
            throw new Error(`Talis returned HTTP ${response.status}`);
          }

          const lists = parseModuleLists(this.baseUrl, await response.json());
          if (!lists) {
            return {
              content: [{ type: "text" as const, text: `Talis returned an unexpected response shape from ${url.toString()}.` }],
              isError: true,
            };
          }
          if (lists.length === 0) {
            return { content: [{ type: "text" as const, text: `No published reading list was found for ${moduleCode}.` }] };
          }
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ moduleCode: normalizeModuleCode(moduleCode), lists }, null, 2) }],
          };
        } catch (error) {
          return errorResult("ReadingLists@UCL", error);
        }
      },
    );

    server.registerTool(
      "reading_list_items",
      {
        title: "Read UCL reading list items",
        description: "Fetch a selected public UCL reading list using Talis Aspire's provider-supported CSV or RIS export. CSV is best for preserving usable ordered list content.",
        inputSchema: z.object({
          listUrl: z.string().url(),
          format: z.enum(["csv", "ris"]).default("csv"),
        }),
        annotations: READ_ONLY,
      },
      async ({ listUrl, format }) => {
        try {
          const url = listExportUrl(this.baseUrl, listUrl, format);
          const response = await fetch(url, {
            headers: {
              Accept: format === "csv" ? "text/csv" : "application/x-research-info-systems",
              "User-Agent": "UCL-Study-Connector/0.1",
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          if (!response.ok) {
            throw new Error(`Talis returned HTTP ${response.status}`);
          }

          const text = await response.text();
          if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
            throw new Error("Reading list export exceeded the 1 MB safety limit.");
          }

          return {
            content: [{
              type: "text" as const,
              text: [`Source: ${url.toString()}`, "", text].join("\n"),
            }],
          };
        } catch (error) {
          return errorResult("ReadingLists@UCL", error);
        }
      },
    );
  }
}

function isStringMap(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.values(value).every((entry) => typeof entry === "string");
}

function errorResult(provider: string, error: unknown) {
  const message = describeRequestError(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: `${provider} request failed: ${message}` }],
  };
}
