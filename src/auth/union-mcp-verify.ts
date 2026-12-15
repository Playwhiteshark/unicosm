import "../load-settings.js";

import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

const UNION_SECTIONS = [
  "memberships",
  "bookings",
  "tickets",
  "orders",
  "courses",
  "submissions",
  "elections",
  "saved",
] as const;

type ToolResult = {
  isError?: boolean | undefined;
  content?: unknown[] | undefined;
};

type JsonRecord = Record<string, unknown>;

async function main(): Promise<void> {
  const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [tsxCli, path.resolve("src/index.ts")],
    env: getDefaultEnvironment(),
  });
  const client = new Client({ name: "ucl-study-union-mcp-verifier", version: "0.1.0" }, { capabilities: {} });

  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const toolNames = new Set(listed.tools.map((tool) => tool.name));
    for (const required of ["union_status", "union_account_section"]) {
      if (!toolNames.has(required)) throw new Error(`Local MCP server did not expose ${required}.`);
    }

    const status = parseJsonToolResult("union_status", await client.callTool({
      name: "union_status",
      arguments: {},
    }));
    if (!isRecord(status) || status.authenticated !== true) {
      throw new Error("union_status did not confirm an authenticated Students' Union session.");
    }

    const sections: Array<Record<string, unknown>> = [];
    for (const section of UNION_SECTIONS) {
      const value = parseJsonToolResult("union_account_section", await client.callTool({
        name: "union_account_section",
        arguments: { section },
      }));
      if (!isRecord(value) || value.section !== section || typeof value.text !== "string") {
        throw new Error(`union_account_section returned an invalid ${section} payload.`);
      }
      sections.push({
        section,
        ok: true,
        accountPath: typeof value.accountPath === "string" ? value.accountPath : null,
        textChars: value.text.length,
        truncated: value.truncated === true,
      });
    }

    console.log(JSON.stringify({
      ok: true,
      tools: ["union_status", "union_account_section"],
      status: {
        authenticated: true,
        accountPath: typeof status.accountPath === "string" ? status.accountPath : null,
      },
      sections,
      privateContentPrinted: false,
      note: "This verifier calls the real local MCP tools but prints only redacted paths and content lengths, never private Union account text.",
    }, null, 2));
  } finally {
    await client.close();
  }
}

function parseJsonToolResult(name: string, result: ToolResult): unknown {
  const text = textParts(result).join("\n").trim();
  if (result.isError) throw new Error(text || `${name} returned an MCP error.`);
  if (!text) throw new Error(`${name} returned no text payload.`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${name} returned non-JSON text.`);
  }
}

function textParts(result: ToolResult): string[] {
  if (!Array.isArray(result.content)) return [];
  return result.content.flatMap((item) => {
    if (!isRecord(item) || item.type !== "text" || typeof item.text !== "string") return [];
    return [item.text];
  });
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Students' Union MCP verification failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
  process.exitCode = 1;
});
