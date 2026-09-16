import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";

import { DeviceSession, type DeviceToolCall, type DeviceToolResult } from "./device-session.js";
import { createRelayOAuthProvider, type RequiredFetchHandler } from "./oauth-provider.js";
import type { RelayEnv } from "./relay-env.js";
import { registerCoreRelayTools } from "./relay-core-tools.js";
import { registerDiscoveryRelayTools } from "./relay-discovery-tools.js";
import { registerLibraryRelayTools } from "./relay-library-tools.js";
import { registerMoodleRelayTools } from "./relay-moodle-tools.js";
import { registerReadingRelayTools } from "./relay-reading-tools.js";
import { registerUnionRelayTools } from "./relay-union-tools.js";
import { installOAuthToolList } from "./relay-tools.js";
import { forwardReviewerDemo, REVIEWER_ACCOUNT_ID } from "./reviewer-demo.js";

export { DeviceSession };

function createServer(env: RelayEnv): McpServer {
  const server = new McpServer(
    { name: "ucl-study-connector-relay", version: "0.1.0" },
    {
      instructions: [
        "UCL Study Connector relay exposes a read-only study tool surface.",
        "Normal user grants forward to the paired local connector; the dedicated reviewer grant serves synthetic deterministic fixtures without UCL credentials.",
        "Use Moodle tools for enrolled course content, union_* for the student's authenticated Students' Union UCL account state, reading_list_* for lecturer reading lists, library_* for UCL Explore discovery, ucl_discovery_record for known Discovery records, and document_search only for previously read local cached documents.",
        "For the student's own Union memberships, bookings, tickets, orders, courses/training, submissions, elections or saved items, prefer union_account_section over public Union listings.",
      ].join(" "),
    },
  );

  const forward = async (call: DeviceToolCall): Promise<DeviceToolResult> => {
    const accountId = authenticatedAccountId();
    if (accountId === REVIEWER_ACCOUNT_ID) return forwardReviewerDemo(call);
    if (accountId !== env.DEV_ACCOUNT_ID) {
      return { type: "tool_result", requestId: call.requestId, ok: false, error: "Authenticated relay account is not recognized." };
    }
    const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(env.DEV_ACCOUNT_ID));
    return await stub.forward(call);
  };

  registerCoreRelayTools(server, forward);
  registerMoodleRelayTools(server, forward);
  registerUnionRelayTools(server, forward);
  registerReadingRelayTools(server, forward);
  registerLibraryRelayTools(server, forward);
  registerDiscoveryRelayTools(server, forward);
  installOAuthToolList(server);

  return server;
}

function authenticatedAccountId(): string | null {
  const auth = getMcpAuthContext();
  const accountId = auth?.props?.accountId;
  return typeof accountId === "string" && accountId.length > 0 ? accountId : null;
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
