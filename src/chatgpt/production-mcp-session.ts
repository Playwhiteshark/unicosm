import path from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

import {
  assertArgumentsWithinProductionLimit,
  assertProductionToolName,
  auditProductionTools,
  normalizeProductionToolResult,
  PRODUCTION_TOOL_DEADLINE_MS,
  type ProductionToolAudit,
  type ProductionToolName,
} from "./production-tool-policy.js";

export type ProductionMcpLaunch = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
};

export class ProductionMcpSession {
  private client: Client | undefined;
  private transport: StdioClientTransport | undefined;
  private serialTail: Promise<void> = Promise.resolve();

  constructor(private readonly launch: ProductionMcpLaunch = {}) {}

  async connect(): Promise<void> {
    if (this.client) return;

    const client = new Client(
      { name: "ucl-study-companion", version: "0.1.0" },
      { capabilities: {} },
    );
    const transport = new StdioClientTransport({
      command: this.launch.command ?? process.execPath,
      args: this.launch.args ?? [path.resolve("dist/index.js")],
      env: this.launch.env ?? getDefaultEnvironment(),
      stderr: "inherit",
    });

    await client.connect(transport);
    this.client = client;
    this.transport = transport;
  }

  async auditTools(): Promise<ProductionToolAudit> {
    const client = this.requireClient();
    const response = await client.listTools();
    const rawTools = Array.isArray(response.tools) ? response.tools : [];
    return auditProductionTools(rawTools);
  }

  async callTool(name: string, argumentsValue: Record<string, unknown>): Promise<string> {
    const approvedName = assertProductionToolName(name);
    assertArgumentsWithinProductionLimit(argumentsValue);

    return this.enqueue(async () => {
      const client = this.requireClient();
      // The SDK's default 60 s request timeout is shorter than the relay's
      // 90 s deadline; a cold hosted call (browser launch, Moodle, Panopto
      // LTI, captions) can need most of that budget.
      const result = await client.callTool(
        { name: approvedName, arguments: argumentsValue },
        { timeout: PRODUCTION_TOOL_DEADLINE_MS - 5_000 },
      );
      return normalizeProductionToolResult(approvedName, result);
    });
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.transport = undefined;
    if (client) await client.close();
  }

  private requireClient(): Client {
    if (!this.client) {
      throw new Error("Production MCP session is not connected.");
    }
    return this.client;
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.serialTail.then(run, run);
    this.serialTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export function isProductionToolAvailable(audit: ProductionToolAudit, name: ProductionToolName): boolean {
  return audit.approved.some((tool) => tool.name === name);
}
