import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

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

export function listExportUrl(baseUrl: string, listUrl: string, format: "csv" | "ris" = "csv"): URL {
  const base = new URL(`${baseUrl.replace(/\/+$/, "")}/`);
  const url = new URL(listUrl, base);

  if (url.hostname !== base.hostname) {
    throw new Error(`Refusing non-UCL ReadingLists host: ${url.hostname}`);
  }
  if (!url.pathname.startsWith("/lists/")) {
    throw new Error("Reading list URL must point to /lists/<id>.");
  }

  url.protocol = base.protocol;
  url.host = base.host;
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\.(?:html|json|rdf|csv|ris)$/i, "") + `.${format}`;
  return url;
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
          periodSlug: z.string().min(1).optional().describe("Optional exact Talis time-period slug, for example 2026-27 if UCL exposes that slug."),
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

          const data: unknown = await response.json();
          if (!isStringMap(data)) {
            return {
              content: [{ type: "text" as const, text: `Talis returned an unexpected response shape from ${url.toString()}.` }],
              isError: true,
            };
          }

          const lists = Object.entries(data).map(([url, title]) => ({ title: title.trim(), url }));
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
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: `${provider} request failed: ${message}` }],
  };
}
