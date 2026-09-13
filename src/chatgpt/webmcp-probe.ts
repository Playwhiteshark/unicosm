import { randomBytes } from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

import { renderWebMcpProbePage, WEBMCP_PROBE_TOOL } from "./webmcp-probe-page.js";

export const WEBMCP_PROBE_HOST = "127.0.0.1";
export const WEBMCP_PROBE_DEFAULT_PORT = 43_127;

export function parseProbePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return WEBMCP_PROBE_DEFAULT_PORT;
  if (!/^\d+$/.test(raw.trim())) throw new Error("UCL_WEBMCP_PORT must be an integer between 1024 and 65535.");
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    throw new Error("UCL_WEBMCP_PORT must be an integer between 1024 and 65535.");
  }
  return port;
}

export function isAllowedProbeHost(hostHeader: string | undefined, port: number): boolean {
  return hostHeader === `${WEBMCP_PROBE_HOST}:${port}`;
}

export function probeSecurityHeaders(nonce: string): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Content-Security-Policy": [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "connect-src 'none'",
    ].join("; "),
    "Cross-Origin-Resource-Policy": "same-origin",
    "Origin-Agent-Cluster": "?1",
    "Permissions-Policy": "tools=(self)",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
}

export function createProbeServer(port: number): http.Server {
  const nonce = randomBytes(18).toString("base64url");
  return http.createServer((request, response) => {
    if (!isAllowedProbeHost(request.headers.host, port)) {
      response.writeHead(421, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      response.end("Refusing unexpected Host header.\n");
      return;
    }

    const url = new URL(request.url ?? "/", `http://${WEBMCP_PROBE_HOST}:${port}`);
    if (request.method !== "GET" || url.pathname !== "/" || url.search !== "") {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      response.end("Not found.\n");
      return;
    }

    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      ...probeSecurityHeaders(nonce),
    });
    response.end(renderWebMcpProbePage(nonce));
  });
}

export async function startProbeServer(port = parseProbePort(process.env.UCL_WEBMCP_PORT)): Promise<http.Server> {
  const server = createProbeServer(port);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, WEBMCP_PROBE_HOST, () => resolve());
  });
  return server;
}

async function main(): Promise<void> {
  const port = parseProbePort(process.env.UCL_WEBMCP_PORT);
  const server = await startProbeServer(port);
  console.log(`UCL WebMCP probe listening only on http://${WEBMCP_PROBE_HOST}:${port}/`);
  console.log("Open that URL in ChatGPT Desktop > Work > built-in browser (Ctrl+Shift+B).");
  console.log(`If site tools are available, ask ChatGPT to call ${WEBMCP_PROBE_TOOL}.`);
  console.log("This probe does not access Moodle or start the UCL Study Connector MCP server.");

  const stop = () => server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error(`WebMCP probe failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
