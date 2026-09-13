import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import {
  PROVIDER_READ_ONLY,
  registerForwardedTool,
  type DeviceForwarder,
} from "./relay-tools.js";

export function registerReadingRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "reading_list_for_module",
    title: "Find UCL reading list",
    description: "Find published ReadingLists@UCL lists linked to a module code using Talis Aspire's public list-linking API.",
    inputSchema: z.object({
      moduleCode: z.string().min(1),
      periodSlug: z.string().min(1).optional().describe("Optional exact Talis time-period slug, for example 2026-27 if UCL exposes that slug."),
    }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "reading_list_items",
    title: "Read UCL reading list items",
    description: "Fetch a selected public UCL reading list using Talis Aspire's provider-supported CSV or RIS export.",
    inputSchema: z.object({
      listUrl: z.string().url(),
      format: z.enum(["csv", "ris"]).default("csv"),
    }),
    annotations: PROVIDER_READ_ONLY,
  });
}
