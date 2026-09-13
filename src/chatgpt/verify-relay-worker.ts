import "dotenv/config";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { DeviceCompanion, loadDeviceCompanionConfig } from "./device-companion.js";
import { normalizeProductionToolResult } from "./production-tool-policy.js";

const DEFAULT_MCP_URL = "http://127.0.0.1:8787/mcp";
const CONNECT_RETRIES = 20;
const RETRY_DELAY_MS = 250;

async function main(): Promise<void> {
  const mcpUrl = new URL(process.env.UCL_RELAY_MCP_URL?.trim() || DEFAULT_MCP_URL);
  if (mcpUrl.protocol !== "https:" && !isLoopbackHttp(mcpUrl)) {
    throw new Error("UCL_RELAY_MCP_URL must use https://, except http://localhost/127.0.0.1 for local development.");
  }

  const mcpToken = process.env.UCL_RELAY_MCP_DEV_TOKEN?.trim();
  if (!mcpToken) throw new Error("UCL_RELAY_MCP_DEV_TOKEN is required for the development relay verifier.");

  const companion = new DeviceCompanion(loadDeviceCompanionConfig());
  const client = new Client(
    { name: "ucl-study-relay-verifier", version: "0.1.0" },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${mcpToken}`,
      },
    },
  });

  await companion.start();
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    if (!names.includes("connector_status")) {
      throw new Error("Remote relay MCP did not expose connector_status.");
    }

    let finalResult: Awaited<ReturnType<Client["callTool"]>> | undefined;
    for (let attempt = 1; attempt <= CONNECT_RETRIES; attempt += 1) {
      const result = await client.callTool({ name: "connector_status", arguments: {} });
      finalResult = result;
      if (!result.isError) break;

      const text = extractText(result.content);
      const retryable = /offline|session count|disconnected|paired device/i.test(text);
      if (!retryable || attempt === CONNECT_RETRIES) break;
      await delay(RETRY_DELAY_MS);
    }

    if (!finalResult) throw new Error("Remote relay MCP returned no connector_status result.");
    const content = normalizeProductionToolResult("connector_status", finalResult);

    console.log(JSON.stringify({
      ok: true,
      remoteMcpUrl: `${mcpUrl.protocol}//${mcpUrl.host}${mcpUrl.pathname}`,
      remoteTools: names,
      connectorStatus: JSON.parse(content) as unknown,
      path: "MCP client -> Worker /mcp -> Durable Object -> companion WebSocket -> local stdio MCP",
      providerRequestsPerformed: false,
    }, null, 2));
  } finally {
    await Promise.allSettled([client.close(), companion.stop()]);
  }
}

function extractText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((item): item is { type: "text"; text: string } => (
      typeof item === "object"
      && item !== null
      && (item as Record<string, unknown>).type === "text"
      && typeof (item as Record<string, unknown>).text === "string"
    ))
    .map((item) => item.text)
    .join("\n");
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Relay Worker verification failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
  process.exitCode = 1;
});
