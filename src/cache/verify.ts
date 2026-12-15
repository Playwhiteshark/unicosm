import "../load-settings.js";

import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

type ToolResult = {
  isError?: boolean;
  content?: unknown[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textParts(result: ToolResult): string[] {
  if (!Array.isArray(result.content)) return [];
  return result.content.flatMap((item) => {
    if (!isRecord(item) || item.type !== "text" || typeof item.text !== "string") return [];
    return [item.text];
  });
}

function parseJsonResult(name: string, result: ToolResult): unknown {
  const text = textParts(result).join("\n").trim();
  if (result.isError) throw new Error(text || `${name} returned an MCP error.`);
  if (!text) throw new Error(`${name} returned no text payload.`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${name} returned non-JSON text.`);
  }
}

function stringFlag(args: string[], flag: string): string | undefined {
  const position = args.indexOf(flag);
  if (position < 0) return undefined;
  const value = args[position + 1]?.trim();
  if (!value) throw new Error(`${flag} requires a value.`);
  return value;
}

function integerFlag(args: string[], flag: string): number | undefined {
  const raw = stringFlag(args, flag);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`${flag} requires a positive integer.`);
  return Number(raw);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const query = stringFlag(args, "--query");
  const limit = integerFlag(args, "--limit") ?? 8;
  const courseId = integerFlag(args, "--course-id");
  const provider = stringFlag(args, "--provider");
  if (limit > 20) throw new Error("--limit must be between 1 and 20.");

  const client = new Client(
    { name: "ucl-study-cache-verifier", version: "0.1.0" },
    { capabilities: {} },
  );
  const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [tsxCli, path.resolve("src/index.ts")],
    env: getDefaultEnvironment(),
    stderr: "inherit",
  });

  await client.connect(transport);
  try {
    const statusResult = await client.callTool({
      name: "document_cache_status",
      arguments: {},
    }) as ToolResult;
    const status = parseJsonResult("document_cache_status", statusResult);

    let search: unknown;
    if (query) {
      const searchResult = await client.callTool({
        name: "document_search",
        arguments: {
          query,
          limit,
          ...(provider ? { provider } : {}),
          ...(courseId !== undefined ? { courseId } : {}),
        },
      }) as ToolResult;
      search = parseJsonResult("document_search", searchResult);
    }

    console.log(JSON.stringify({
      status,
      ...(query ? { search } : {}),
      providerRequestsPerformed: false,
      next: query
        ? "Repeat this command to confirm local search stays provider-free, or clear with: npm run cache:clear"
        : "Search the local cache with: npm run verify:document-cache -- --query \"<terms>\"",
      note: "This verifier calls only document_cache_status/document_search on the public MCP surface. Those tools read local derived cache state and do not contact Moodle or other providers.",
    }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Document cache verification failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
