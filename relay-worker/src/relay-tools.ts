import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { DeviceToolCall, DeviceToolResult } from "./device-session.js";

export const LOCAL_READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

// Provider-backed tools also only read data. They do not create, update, submit,
// publish or otherwise change state outside the connector.
export const PROVIDER_READ_ONLY = LOCAL_READ_ONLY;

export const LOCAL_CACHE_WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const OAUTH_SECURITY_SCHEMES = [{ type: "oauth2", scopes: ["mcp:read"] }] as const;

type RelayToolAnnotations =
  | typeof LOCAL_READ_ONLY
  | typeof PROVIDER_READ_ONLY
  | typeof LOCAL_CACHE_WRITE;

type RelayToolAdvertisement = {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  annotations: RelayToolAnnotations;
};

const relayToolAdvertisements = new WeakMap<McpServer, RelayToolAdvertisement[]>();

/** `notice`: something of Unicosm's own to add after the answer (an update notice). */
export type DeviceForwarder = (call: DeviceToolCall) => Promise<DeviceToolResult & { notice?: string }>;

export function registerForwardedTool(
  server: McpServer,
  forward: DeviceForwarder,
  options: RelayToolAdvertisement,
): void {
  server.registerTool(
    options.name,
    {
      title: options.title,
      description: options.description,
      inputSchema: options.inputSchema,
      annotations: options.annotations,
    },
    async (input) => {
      const result = await forward({
        type: "tool_call",
        requestId: crypto.randomUUID(),
        tool: options.name,
        arguments: input as Record<string, unknown>,
        deadlineMs: 90_000,
      });
      if (!result.ok) {
        return { isError: true, content: [{ type: "text" as const, text: result.error }] };
      }
      return { content: [result.content, ...(result.notice ? [result.notice] : [])].map((text) => ({ type: "text" as const, text })) };
    },
  );

  const advertisements = relayToolAdvertisements.get(server) ?? [];
  advertisements.push(options);
  relayToolAdvertisements.set(server, advertisements);
}

export function installOAuthToolList(server: McpServer): void {
  const advertisements = relayToolAdvertisements.get(server) ?? [];

  server.server.setRequestHandler("tools/list", async () => ({
    tools: advertisements.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: toObjectInputSchema(tool.inputSchema),
      annotations: tool.annotations,
      securitySchemes: OAUTH_SECURITY_SCHEMES.map((scheme) => ({
        type: scheme.type,
        scopes: [...scheme.scopes],
      })),
    })),
  }));
}

function toObjectInputSchema(schema: z.ZodTypeAny): Record<string, unknown> & { type: "object" } {
  const jsonSchema = z.toJSONSchema(schema, { io: "input", target: "draft-2020-12" });
  if (jsonSchema.type !== "object") {
    throw new Error("Relay MCP tool input schemas must serialize to JSON Schema objects.");
  }
  return jsonSchema as Record<string, unknown> & { type: "object" };
}
