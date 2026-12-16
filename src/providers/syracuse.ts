import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { SyracuseConfig } from "../config.js";
import { searchSyracuse, SYRACUSE_DEFAULT_USER_AGENT, SYRACUSE_MAX_LIMIT, type FetchLike } from "../library/syracuse.js";
import { describeRequestError } from "./request-errors.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/**
 * Library search for Archimed Syracuse catalogues, through the portal's own
 * JSON search service (src/library/syracuse.ts). Only library_search: the
 * search service has no record, citation or suggestion call to back the
 * other Primo tools faithfully.
 */
export class SyracuseProvider {
  constructor(
    private readonly config: SyracuseConfig,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {}

  get enabled(): boolean {
    return this.config.enabled;
  }

  register(server: McpServer): void {
    server.registerTool(
      "library_search",
      {
        title: "Search the library catalogue",
        description: "Search the university library catalogue (Archimed Syracuse). Returns metadata (title, creators, date, publisher, ISBN, type), the record's catalogue page and any online-access links; not full text and not shelf availability. `page` is 0-based, in pages of `limit`.",
        inputSchema: z.object({
          query: z.string().min(1).max(500),
          limit: z.number().int().min(1).max(SYRACUSE_MAX_LIMIT).default(10),
          page: z.number().int().min(0).max(10_000).default(0),
          includeFacets: z.boolean().default(false).describe("Also return the catalogue's facet counts (document type, language, year...)."),
        }),
        annotations: READ_ONLY,
      },
      async ({ query, limit, page, includeFacets }) => this.search(query, limit, page, includeFacets),
    );
  }

  async search(query: string, limit: number, page: number, includeFacets: boolean) {
    try {
      const found = await searchSyracuse({
        baseUrl: this.config.baseUrl,
        query,
        limit,
        page,
        fetchImpl: this.fetchImpl,
        userAgent: SYRACUSE_DEFAULT_USER_AGENT,
      });
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            provider: "syracuse",
            catalogue: this.config.baseUrl,
            query,
            total: found.total,
            page,
            limit,
            hasMore: page * limit + found.results.length < found.total,
            results: found.results,
            ...(includeFacets && found.facets ? { facets: found.facets } : {}),
          }, null, 2),
        }],
      };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: `Library catalogue search failed: ${describeRequestError(error)}` }],
      };
    }
  }
}
