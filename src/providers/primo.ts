import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { PrimoConfig } from "../config.js";
import { ChildMcpClient, childFailure } from "../mcp/child.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export class PrimoProvider {
  private readonly child?: ChildMcpClient;

  constructor(private readonly config: PrimoConfig) {
    if (config.enabled) {
      this.child = new ChildMcpClient({
        name: "primo",
        command: config.command,
        args: config.args,
        env: config.env,
      });
    }
  }

  get enabled(): boolean {
    return Boolean(this.child);
  }

  register(server: McpServer): void {
    server.registerTool(
      "library_search",
      {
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
        annotations: READ_ONLY,
      },
      async (input) => this.forward("primo_search", {
        query: input.query,
        field: input.field,
        scope: "everything",
        sort_by: input.sortBy,
        limit: input.limit,
        offset: input.offset,
        ...(input.resourceType ? { resource_type: input.resourceType } : {}),
        ...(input.dateFrom ? { date_from: input.dateFrom } : {}),
        ...(input.dateTo ? { date_to: input.dateTo } : {}),
        ...(input.peerReviewed !== undefined ? { peer_reviewed: input.peerReviewed } : {}),
      }),
    );

    server.registerTool(
      "library_record",
      {
        title: "Read UCL Library record",
        description: "Get detailed Primo metadata for one record returned by library_search.",
        inputSchema: z.object({ recordId: z.string().min(1) }),
        annotations: READ_ONLY,
      },
      async ({ recordId }) => this.forward("primo_get_record", { record_id: recordId }),
    );

    server.registerTool(
      "library_suggest",
      {
        title: "Suggest UCL Library search terms",
        description: "Get Primo autocomplete suggestions for a partial search term.",
        inputSchema: z.object({ query: z.string().min(1) }),
        annotations: READ_ONLY,
      },
      async ({ query }) => this.forward("primo_suggest", { query }),
    );

    server.registerTool(
      "library_cite",
      {
        title: "Format UCL Library citations",
        description: "Format citations for Primo records. Always verify generated citations before submission.",
        inputSchema: z.object({
          recordIds: z.array(z.string().min(1)).min(1).max(50),
          style: z.enum(["apa7", "harvard", "chicago", "ieee", "vancouver"]).default("apa7"),
        }),
        annotations: READ_ONLY,
      },
      async ({ recordIds, style }) => this.forward("primo_cite", { record_ids: recordIds, style }),
    );
  }

  async close(): Promise<void> {
    await this.child?.close();
  }

  private async forward(name: string, args: Record<string, unknown>) {
    if (!this.child) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: "UCL Explore/Primo support is disabled by UCL_STUDY_DISABLE_PRIMO=1." }],
      };
    }

    try {
      return await this.child.callTool(name, args) as any;
    } catch (error) {
      return childFailure(
        "UCL Explore/Primo (requires `uvx` on PATH; install uv if it is missing)",
        error,
      );
    }
  }
}
