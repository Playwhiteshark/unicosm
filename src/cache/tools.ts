import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { DocumentCache } from "./document-cache.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export function registerDocumentCacheTools(server: McpServer, cache: DocumentCache): void {
  server.registerTool(
    "document_cache_status",
    {
      title: "Document cache status",
      description: "Show the local disposable extracted-document cache status. This cache contains only documents that were explicitly read through the connector.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () => textResult(await cache.status()),
  );

  server.registerTool(
    "document_search",
    {
      title: "Search cached study documents",
      description: "Lexically search locally cached extracted text from documents the user explicitly read earlier. This tool never downloads provider content or crawls courses.",
      inputSchema: z.object({
        query: z.string().min(1),
        limit: z.number().int().min(1).max(20).default(8),
        provider: z.string().min(1).optional(),
        courseId: z.number().int().positive().optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ query, limit, provider, courseId }) => {
      try {
        return textResult(await cache.search(query, {
          limit,
          ...(provider ? { provider } : {}),
          ...(courseId !== undefined ? { courseId } : {}),
        }));
      } catch (error) {
        return {
          isError: true,
          content: [{
            type: "text" as const,
            text: error instanceof Error ? error.message : String(error),
          }],
        };
      }
    },
  );
}

function textResult(value: unknown) {
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify(value, null, 2),
    }],
  };
}
