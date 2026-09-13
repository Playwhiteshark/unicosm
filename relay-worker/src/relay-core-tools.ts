import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import {
  LOCAL_READ_ONLY,
  registerForwardedTool,
  type DeviceForwarder,
} from "./relay-tools.js";

export function registerCoreRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "connector_status",
    title: "UCL Study Connector status",
    description: "Show enabled providers and local configuration state without revealing credentials.",
    inputSchema: z.object({}),
    annotations: LOCAL_READ_ONLY,
  });

  registerForwardedTool(server, forward, {
    name: "document_cache_status",
    title: "Document cache status",
    description: "Show the local disposable extracted-document cache status. This cache contains only documents that were explicitly read through the connector.",
    inputSchema: z.object({}),
    annotations: LOCAL_READ_ONLY,
  });

  registerForwardedTool(server, forward, {
    name: "document_search",
    title: "Search cached study documents",
    description: "Lexically search locally cached extracted text from documents the user explicitly read earlier. This tool never downloads provider content or crawls courses.",
    inputSchema: z.object({
      query: z.string().min(1),
      limit: z.number().int().min(1).max(20).default(8),
      provider: z.string().min(1).optional(),
      courseId: z.number().int().positive().optional(),
    }),
    annotations: LOCAL_READ_ONLY,
  });
}
