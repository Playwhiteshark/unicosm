import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import * as z from "zod/v4";

import { DeviceSession, type DeviceToolCall } from "./device-session.js";

export { DeviceSession };

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function createServer(env: Env): McpServer {
  const server = new McpServer(
    { name: "ucl-study-connector-relay", version: "0.1.0" },
    {
      instructions: "Development vertical slice for the UCL Study Connector relay. Calls are forwarded to the paired local connector. The relay does not hold UCL credentials.",
    },
  );

  server.registerTool(
    "connector_status",
    {
      title: "UCL Study Connector status",
      description: "Check the paired local UCL Study Connector and return its provider status.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () => {
      const call: DeviceToolCall = {
        type: "tool_call",
        requestId: crypto.randomUUID(),
        tool: "connector_status",
        arguments: {},
        deadlineMs: 15_000,
      };
      const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(env.DEV_ACCOUNT_ID));
      const result = await stub.forward(call);
      if (!result.ok) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: result.error }],
        };
      }
      return {
        content: [{ type: "text" as const, text: result.content }],
      };
    },
  );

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
