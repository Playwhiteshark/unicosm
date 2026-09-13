import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import {
  PROVIDER_READ_ONLY,
  registerForwardedTool,
  type DeviceForwarder,
} from "./relay-tools.js";

export function registerLibraryRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "library_search",
    title: "Search UCL Library",
    description: "Search UCL Explore/Primo across the verified Everything / MyInst_and_CI scope. Returns metadata and availability, not bulk full text.",
    inputSchema: z.object({
      query: z.string().min(1),
      field: z.enum(["any", "title", "creator", "sub", "isbn", "oclcnum"]).default("any"),
      sortBy: z.enum(["rank", "date", "title"]).default("rank"),
      limit: z.number().int().min(1).max(50).default(10),
      offset: z.number().int().min(0).default(0),
      resourceType: z.enum(["books", "articles", "journals", "dissertations", "conference_proceedings"]).optional(),
      dateFrom: z.string().regex(/^\d{4}$/).optional(),
      dateTo: z.string().regex(/^\d{4}$/).optional(),
      peerReviewed: z.boolean().optional(),
    }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "library_record",
    title: "Read UCL Library record",
    description: "Get detailed Primo metadata for one record returned by library_search.",
    inputSchema: z.object({ recordId: z.string().min(1) }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "library_suggest",
    title: "Suggest UCL Library search terms",
    description: "Get Primo autocomplete suggestions for a partial search term.",
    inputSchema: z.object({ query: z.string().min(1) }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "library_cite",
    title: "Format UCL Library citations",
    description: "Format citations for Primo records. Always verify generated citations before submission.",
    inputSchema: z.object({
      recordIds: z.array(z.string().min(1)).min(1).max(50),
      style: z.enum(["apa7", "harvard", "chicago", "ieee", "vancouver"]).default("apa7"),
    }),
    annotations: PROVIDER_READ_ONLY,
  });
}
