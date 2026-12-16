import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RECORD_BYTES = 2_000_000;
const MAX_FILE_BYTES = 25_000_000;

export function discoveryRecordUrl(baseUrl: string, eprintId: string): URL {
  const id = eprintId.trim();
  if (!/^\d+$/.test(id)) {
    throw new Error("UCL Discovery eprint ID must be numeric.");
  }
  return new URL(`/id/eprint/${id}/`, `${baseUrl.replace(/\/+$/, "")}/`);
}

export function assertDiscoveryFileUrl(baseUrl: string, fileUrl: string): URL {
  const base = new URL(`${baseUrl.replace(/\/+$/, "")}/`);
  const url = new URL(fileUrl, base);
  if (url.protocol !== "https:") {
    throw new Error("UCL Discovery file URL must use HTTPS.");
  }
  if (url.hostname !== base.hostname) {
    throw new Error(`Refusing non-UCL Discovery host: ${url.hostname}`);
  }
  if (!url.pathname.startsWith("/id/eprint/")) {
    throw new Error("UCL Discovery file URL must be under /id/eprint/.");
  }
  return url;
}

export class DiscoveryProvider {
  constructor(private readonly baseUrl: string) {}

  register(server: McpServer): void {
    server.registerTool(
      "ucl_discovery_record",
      {
        title: "Read UCL Discovery record",
        description: "Fetch the public UCL Discovery record page for a numeric eprint ID. Returns compact text plus same-record file links so an open file can be selected explicitly.",
        inputSchema: z.object({ eprintId: z.string().regex(/^\d+$/) }),
        annotations: READ_ONLY,
      },
      async ({ eprintId }) => {
        try {
          const url = discoveryRecordUrl(this.baseUrl, eprintId);
          const response = await fetch(url, {
            headers: { Accept: "text/html", "User-Agent": "Unicosm/0.1" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            redirect: "follow",
          });
          if (response.headers.get("cf-mitigated") === "challenge") {
            throw new Error(`UCL Discovery's bot check stopped this request (it challenges some server addresses, often Cloudflare's). Open the record directly: ${url}`);
          }
          if (!response.ok) throw new Error(`UCL Discovery returned HTTP ${response.status}`);

          const html = await limitedText(response, MAX_RECORD_BYTES);
          const text = htmlToCompactText(html);
          const files = extractDiscoveryFiles(this.baseUrl, html);
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                provider: "ucl-discovery",
                eprintId,
                authoritativeUrl: url.toString(),
                text,
                files,
              }, null, 2),
            }],
          };
        } catch (error) {
          return errorResult(error);
        }
      },
    );

    server.registerTool(
      "ucl_discovery_fetch_open_file",
      {
        title: "Fetch UCL Discovery open file",
        description: "Fetch one explicitly selected public file URL from a UCL Discovery record. Text-like files are returned as text; other files are embedded as base64 up to 25 MB.",
        inputSchema: z.object({ fileUrl: z.string().url() }),
        annotations: READ_ONLY,
      },
      async ({ fileUrl }) => {
        try {
          const url = assertDiscoveryFileUrl(this.baseUrl, fileUrl);
          const response = await fetch(url, {
            headers: { "User-Agent": "Unicosm/0.1" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            redirect: "follow",
          });
          if (!response.ok) throw new Error(`UCL Discovery returned HTTP ${response.status}`);

          const length = Number(response.headers.get("content-length") ?? "0");
          if (Number.isFinite(length) && length > MAX_FILE_BYTES) {
            throw new Error("Open file exceeds the 25 MB fetch limit.");
          }
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("Open file exceeds the 25 MB fetch limit.");

          const mimeType = (response.headers.get("content-type") ?? "application/octet-stream").split(";", 1)[0]!.trim();
          if (isTextMime(mimeType)) {
            return {
              content: [{
                type: "text" as const,
                text: new TextDecoder("utf-8", { fatal: false }).decode(bytes),
              }],
            };
          }

          return {
            content: [{
              type: "resource" as const,
              resource: {
                uri: url.toString(),
                mimeType,
                blob: Buffer.from(bytes).toString("base64"),
              },
            }],
          } as any;
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  }
}

async function limitedText(response: Response, maxBytes: number): Promise<string> {
  const length = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > maxBytes) throw new Error(`Response exceeds ${maxBytes} byte limit.`);
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error(`Response exceeds ${maxBytes} byte limit.`);
  return text;
}

export function extractDiscoveryFiles(baseUrl: string, html: string): Array<{ name: string; url: string }> {
  const base = new URL(`${baseUrl.replace(/\/+$/, "")}/`);
  const results = new Map<string, string>();
  const anchorPattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchorPattern)) {
    const href = decodeHtml(match[1] ?? "");
    let url: URL;
    try { url = new URL(href, base); } catch { continue; }
    if (url.hostname !== base.hostname || !url.pathname.startsWith("/id/eprint/")) continue;
    if (!/\.(?:pdf|docx?|pptx?|xlsx?|csv|txt|html?|zip)(?:$|[?#])/i.test(url.toString())) continue;
    const name = htmlToCompactText(match[2] ?? "") || url.pathname.split("/").pop() || "file";
    results.set(url.toString(), name);
  }
  return [...results.entries()].map(([url, name]) => ({ name, url }));
}

export function htmlToCompactText(html: string): string {
  return decodeHtml(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?\s*>/gi, "\n")
      .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 100_000);
}

function decodeHtml(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return named[body.toLowerCase()] ?? entity;
  });
}

function isTextMime(mimeType: string): boolean {
  return mimeType.startsWith("text/") || ["application/json", "application/xml", "application/xhtml+xml"].includes(mimeType);
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text" as const, text: `UCL Discovery request failed: ${message}` }] };
}
