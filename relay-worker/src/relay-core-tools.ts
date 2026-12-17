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
    title: "Unicosm status",
    description: "Show what is set up and signed in, and the running version, without revealing credentials. With a computer connected to the Worker it reports both, as computer and worker.",
    inputSchema: z.object({}),
    annotations: LOCAL_READ_ONLY,
  });

  registerForwardedTool(server, forward, {
    name: "document_cache_status",
    title: "Document cache status",
    description: "Show the disposable extracted-document cache status (the computer's and the Worker's, when both exist). The cache contains only documents that were explicitly read through the connector.",
    inputSchema: z.object({}),
    annotations: LOCAL_READ_ONLY,
  });

  registerForwardedTool(server, forward, {
    name: "document_search",
    title: "Search cached study documents",
    description: "Lexically search cached extracted text from documents the user explicitly read earlier (on the computer and in the Worker; each match says which cache). This tool never downloads provider content or crawls courses.",
    inputSchema: z.object({
      query: z.string().min(1),
      limit: z.number().int().min(1).max(20).default(8),
      provider: z.string().min(1).optional(),
      courseId: z.number().int().positive().optional(),
    }),
    annotations: LOCAL_READ_ONLY,
  });
}
