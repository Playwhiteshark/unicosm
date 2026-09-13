import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { DeviceToolCall, DeviceToolResult } from "./device-session.js";

export const LOCAL_READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const PROVIDER_READ_ONLY = {
  ...LOCAL_READ_ONLY,
  openWorldHint: true,
} as const;

export type DeviceForwarder = (call: DeviceToolCall) => Promise<DeviceToolResult>;

export function registerForwardedTool(
  server: McpServer,
  forward: DeviceForwarder,
  options: {
    name: string;
    title: string;
    description: string;
    inputSchema: z.ZodTypeAny;
    annotations: typeof LOCAL_READ_ONLY | typeof PROVIDER_READ_ONLY;
  },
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
      return { content: [{ type: "text" as const, text: result.content }] };
    },
  );
}
