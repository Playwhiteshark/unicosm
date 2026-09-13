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

    const firstMcp = await verifyMcpAccess(mcpUrl, initialTokens);
    const refreshedTokens = await refreshRelayOAuthToken(
      discovery,
      oauthClient,
      initialTokens.refreshToken,
    );
    const secondMcp = await verifyMcpAccess(mcpUrl, refreshedTokens);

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
      },
      remoteTools: firstMcp.toolNames,
      connectorStatus: firstMcp.connectorStatus,
      refreshedConnectorStatus: secondMcp.connectorStatus,
      path: "OAuth MCP client -> public Worker -> Durable Object -> companion WebSocket -> local stdio MCP",
      providerRequestsPerformed: false,
    }, null, 2));
  } finally {
    await companion.stop();
  }
}

async function verifyMcpAccess(mcpUrl: URL, tokens: RelayOAuthTokens): Promise<{
  toolNames: string[];
  connectorStatus: unknown;
}> {
  const client = new Client(
    { name: "ucl-study-oauth-verifier", version: "0.1.0" },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    },
  });

  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const toolNames = listed.tools.map((tool) => tool.name);
    const expected = [...PRODUCTION_TOOL_NAMES];
    if (toolNames.length !== expected.length || expected.some((name) => !toolNames.includes(name))) {
      throw new Error(`Remote OAuth MCP tool surface mismatch: ${toolNames.join(", ")}`);
    }

    const statusResult = await client.callTool({ name: "connector_status", arguments: {} });
    const statusText = normalizeProductionToolResult("connector_status", statusResult);
    return { toolNames, connectorStatus: JSON.parse(statusText) as unknown };
  } finally {
    await client.close();
  }
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Relay OAuth verification failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
  process.exitCode = 1;
});
