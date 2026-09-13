import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";

import { DeviceSession, type DeviceToolCall } from "./device-session.js";
import { createRelayOAuthProvider, type RequiredFetchHandler } from "./oauth-provider.js";
import type { RelayEnv } from "./relay-env.js";
import { registerCoreRelayTools } from "./relay-core-tools.js";
import { registerDiscoveryRelayTools } from "./relay-discovery-tools.js";
import { registerLibraryRelayTools } from "./relay-library-tools.js";
import { registerMoodleRelayTools } from "./relay-moodle-tools.js";
import { registerReadingRelayTools } from "./relay-reading-tools.js";
import { installOAuthToolList } from "./relay-tools.js";

export { DeviceSession };

function createServer(env: RelayEnv): McpServer {
  const server = new McpServer(
    { name: "ucl-study-connector-relay", version: "0.1.0" },
    {
      instructions: [
        "UCL Study Connector relay forwards the approved read-only study tool surface to the paired local connector.",
        "The relay does not hold UCL credentials or provider session state.",
        "Use Moodle tools for enrolled course content, reading_list_* for lecturer reading lists, library_* for UCL Explore discovery, ucl_discovery_record for known Discovery records, and document_search only for previously read local cached documents.",
      ].join(" "),
    },
  );

  const forward = async (call: DeviceToolCall) => {
    const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(env.DEV_ACCOUNT_ID));
    return await stub.forward(call);
  };

  registerCoreRelayTools(server, forward);
  registerMoodleRelayTools(server, forward);
  registerReadingRelayTools(server, forward);
  registerLibraryRelayTools(server, forward);
  registerDiscoveryRelayTools(server, forward);
  installOAuthToolList(server);

  return server;
}

const mcpApiHandler = {
  async fetch(request: Request, env: RelayEnv, ctx: ExecutionContext): Promise<Response> {
    return await createMcpHandler(() => createServer(env))(request, env, ctx);
  },
} satisfies RequiredFetchHandler;

export default {
  async fetch(request: Request, env: RelayEnv, ctx: ExecutionContext): Promise<Response> {
    const provider = createRelayOAuthProvider(request, mcpApiHandler);
    return await provider.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<RelayEnv>;
