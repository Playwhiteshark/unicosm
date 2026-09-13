import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";

import { DeviceSession, type DeviceToolCall } from "./device-session.js";
import { registerCoreRelayTools } from "./relay-core-tools.js";
import { registerDiscoveryRelayTools } from "./relay-discovery-tools.js";
import { registerLibraryRelayTools } from "./relay-library-tools.js";
import { registerMoodleRelayTools } from "./relay-moodle-tools.js";
import { registerReadingRelayTools } from "./relay-reading-tools.js";

export { DeviceSession };

function createServer(env: Env): McpServer {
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

  return server;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, service: "ucl-study-connector-relay" });
    }

    if (url.pathname === "/device") {
      if (!hasBearer(request, env.DEVICE_TOKEN)) {
        return new Response("Unauthorized", { status: 401 });
      }
      if (request.headers.get("x-ucl-account") !== env.DEV_ACCOUNT_ID) {
        return new Response("Unknown account", { status: 403 });
      }
      const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(env.DEV_ACCOUNT_ID));
      return await stub.fetch(request);
    }

    if (url.pathname === "/mcp") {
      if (!hasBearer(request, env.MCP_DEV_TOKEN)) {
        return new Response("Unauthorized", { status: 401 });
      }
      return await createMcpHandler(() => createServer(env))(request, env, ctx);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

function hasBearer(request: Request, expected: string): boolean {
  if (!expected) return false;
  return request.headers.get("Authorization") === `Bearer ${expected}`;
}
