import "dotenv/config";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { DeviceCompanion, loadDeviceCompanionConfig } from "./device-companion.js";
import { PRODUCTION_TOOL_NAMES, normalizeProductionToolResult } from "./production-tool-policy.js";
import {
  assertWrongPairingRejected,
  createPendingAuthorization,
  discoverRelayOAuth,
  exchangeAuthorizationCode,
  openPairingPage,
  refreshRelayOAuthToken,
  registerRelayOAuthClient,
  submitPairing,
  type RelayOAuthTokens,
} from "./relay-oauth-client.js";

const DEFAULT_MCP_URL = "https://your-relay.your-account.workers.dev/mcp";
const UNION_SECTIONS = [
  "memberships",
  "bookings",
  "tickets",
  "orders",
  "courses",
  "submissions",
  "elections",
  "saved",
] as const;

async function main(): Promise<void> {
  const mcpUrl = new URL(process.env.UCL_RELAY_MCP_URL?.trim() || DEFAULT_MCP_URL);
  if (mcpUrl.protocol !== "https:" && !isLoopbackHttp(mcpUrl)) {
    throw new Error("UCL_RELAY_MCP_URL must use HTTPS except for loopback development.");
  }
  const pairingSecret = process.env.UCL_RELAY_PAIRING_SECRET?.trim();
  if (!pairingSecret) throw new Error("UCL_RELAY_PAIRING_SECRET is required for OAuth verification.");

  const companion = new DeviceCompanion(loadDeviceCompanionConfig());
  await companion.start();
  try {
    const discovery = await discoverRelayOAuth(mcpUrl);
    if (discovery.resource !== mcpUrl.toString()) {
      throw new Error(`OAuth resource mismatch: ${discovery.resource}`);
    }

    const oauthClient = await registerRelayOAuthClient(discovery);
    const pending = await createPendingAuthorization(discovery, oauthClient);
    await openPairingPage(pending);
    await assertWrongPairingRejected(pending);
    const callback = await submitPairing(pending, pairingSecret);
    const initialTokens = await exchangeAuthorizationCode(discovery, oauthClient, pending, callback);
    if (!initialTokens.refreshToken) throw new Error("OAuth authorization did not issue a refresh token.");

    const firstMcp = await verifyMcpAccess(mcpUrl, initialTokens, true);
    const refreshedTokens = await refreshRelayOAuthToken(
      discovery,
      oauthClient,
      initialTokens.refreshToken,
    );
    const secondMcp = await verifyMcpAccess(mcpUrl, refreshedTokens, false);

    console.log(JSON.stringify({
      ok: true,
      remoteMcpUrl: mcpUrl.toString(),
      oauth: {
        resource: discovery.resource,
        authorizationEndpoint: discovery.authorizationEndpoint,
        tokenEndpoint: discovery.tokenEndpoint,
        registrationEndpoint: discovery.registrationEndpoint,
        pairingPage: "verified",
        wrongPairingSecret: "rejected",
        authorizationCodePkce: "verified",
        refreshToken: "verified",
        toolSecuritySchemes: "verified-on-wire",
        toolAnnotations: "verified",
      },
      remoteTools: firstMcp.toolNames,
      connectorStatus: firstMcp.connectorStatus,
      unionStatus: firstMcp.unionStatus,
      unionSections: firstMcp.unionSections,
      refreshedConnectorStatus: secondMcp.connectorStatus,
      refreshedUnionStatus: secondMcp.unionStatus,
      path: "OAuth MCP client -> public Worker -> Durable Object -> companion WebSocket -> local stdio MCP -> Students' Union UCL",
      providerReadsPerformed: {
        union: true,
        unionSections: UNION_SECTIONS.length,
        moodle: false,
      },
      privateUnionContentPrinted: false,
    }, null, 2));
  } finally {
    await companion.stop();
  }
}

async function verifyMcpAccess(
  mcpUrl: URL,
  tokens: RelayOAuthTokens,
  verifyUnionSections: boolean,
): Promise<{
  toolNames: string[];
  connectorStatus: unknown;
  unionStatus: unknown;
  unionSections: Array<Record<string, unknown>>;
}> {
  const client = new Client(
    { name: "ucl-study-oauth-verifier", version: "0.1.0" },
    { capabilities: {} },
  );
  const wireCapture = createToolsListWireCapture();
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    },
    fetch: wireCapture.fetch,
  });

  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const toolNames = listed.tools.map((tool) => tool.name);
    const expected = [...PRODUCTION_TOOL_NAMES];
    if (toolNames.length !== expected.length || expected.some((name) => !toolNames.includes(name))) {
      throw new Error(`Remote OAuth MCP tool surface mismatch: ${toolNames.join(", ")}`);
    }

    for (const tool of listed.tools) {
      const wireTool = wireCapture.tools.get(tool.name);
      if (!wireTool) {
        const observed = [...wireCapture.contentTypes].join(", ") || "none";
        throw new Error(
          `Remote tool ${tool.name} was not observed in the raw tools/list wire response. `
          + `Observed successful MCP response content types: ${observed}.`,
        );
      }
      assertOAuthToolSecurityScheme(tool.name, wireTool);
      assertReadOnlyToolAnnotations(tool.name, tool as unknown as Record<string, unknown>);
    }

    const connectorStatus = await callJson(client, "connector_status", {});
    const unionStatus = await callJson(client, "union_status", {});
    if (unionStatus.authenticated !== true) {
      throw new Error("union_status did not confirm the real authenticated Students' Union session through the public relay.");
    }

    const unionSections: Array<Record<string, unknown>> = [];
    if (verifyUnionSections) {
      for (const section of UNION_SECTIONS) {
        const value = await callJson(client, "union_account_section", { section });
        if (value.section !== section || typeof value.text !== "string") {
          throw new Error(`union_account_section returned an invalid ${section} payload through the public relay.`);
        }
        unionSections.push({
          section,
          ok: true,
          accountPath: typeof value.accountPath === "string" ? value.accountPath : null,
          textChars: value.text.length,
          truncated: value.truncated === true,
        });
      }
    }

    return { toolNames, connectorStatus, unionStatus, unionSections };
  } finally {
    await client.close();
  }
}

async function callJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  const text = normalizeProductionToolResult(name, result);
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${name} did not return a JSON object.`);
  return value;
}

type ToolsListWireCapture = {
  fetch: typeof fetch;
  tools: Map<string, Record<string, unknown>>;
  contentTypes: Set<string>;
};

function createToolsListWireCapture(): ToolsListWireCapture {
  const tools = new Map<string, Record<string, unknown>>();
  const contentTypes = new Set<string>();
  const baseFetch = globalThis.fetch;

  const captureFetch: typeof fetch = async (input, init) => {
    const response = await baseFetch(input, init);
    await captureToolsListWireResponse(response, tools, contentTypes);
    return response;
  };

  return { fetch: captureFetch, tools, contentTypes };
}

async function captureToolsListWireResponse(
  response: Response,
  tools: Map<string, Record<string, unknown>>,
  contentTypes: Set<string>,
): Promise<void> {
  if (!response.ok) return;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  contentTypes.add(contentType || "(missing content-type)");

  if (contentType.includes("application/json")) {
    let payload: unknown;
    try {
      payload = await response.clone().json();
    } catch {
      return;
    }
    captureToolsFromJsonRpc(payload, tools);
    return;
  }

  if (contentType.includes("text/event-stream")) {
    let body: string;
    try {
      body = await response.clone().text();
    } catch {
      return;
    }
    captureToolsFromEventStream(body, tools);
  }
}

function captureToolsFromEventStream(
  body: string,
  tools: Map<string, Record<string, unknown>>,
): void {
  for (const event of body.split(/\r?\n\r?\n/)) {
    const dataLines = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart());
    if (dataLines.length === 0) continue;

    const data = dataLines.join("\n").trim();
    if (!data || data === "[DONE]") continue;

    try {
      captureToolsFromJsonRpc(JSON.parse(data) as unknown, tools);
    } catch {
      // Ignore non-JSON SSE data; MCP JSON-RPC messages are the only payloads relevant here.
    }
  }
}

function captureToolsFromJsonRpc(
  payload: unknown,
  tools: Map<string, Record<string, unknown>>,
): void {
  if (Array.isArray(payload)) {
    for (const item of payload) captureToolsFromJsonRpc(item, tools);
    return;
  }
  if (!isRecord(payload)) return;

  const result = payload.result;
  if (!isRecord(result) || !Array.isArray(result.tools)) return;

  for (const candidate of result.tools) {
    if (!isRecord(candidate) || typeof candidate.name !== "string") continue;
    tools.set(candidate.name, candidate);
  }
}

function assertOAuthToolSecurityScheme(name: string, tool: Record<string, unknown>): void {
  const schemes = tool.securitySchemes;
  if (!Array.isArray(schemes) || schemes.length !== 1) {
    throw new Error(`Remote tool ${name} did not advertise exactly one OAuth security scheme on the wire.`);
  }
  const scheme = schemes[0];
  if (!isRecord(scheme)) {
    throw new Error(`Remote tool ${name} advertised an invalid OAuth security scheme on the wire.`);
  }
  const scopes = scheme.scopes;
  if (
    scheme.type !== "oauth2"
    || !Array.isArray(scopes)
    || scopes.length !== 1
    || scopes[0] !== "mcp:read"
  ) {
    throw new Error(`Remote tool ${name} did not advertise OAuth scope mcp:read on the wire.`);
  }
}

function assertReadOnlyToolAnnotations(name: string, tool: Record<string, unknown>): void {
  const annotations = tool.annotations;
  if (!isRecord(annotations)) {
    throw new Error(`Remote tool ${name} did not advertise tool annotations.`);
  }
  if (
    annotations.readOnlyHint !== true
    || annotations.destructiveHint !== false
    || annotations.idempotentHint !== true
    || annotations.openWorldHint !== false
  ) {
    throw new Error(`Remote tool ${name} did not advertise the expected read-only annotations.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Relay OAuth verification failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
  process.exitCode = 1;
});
