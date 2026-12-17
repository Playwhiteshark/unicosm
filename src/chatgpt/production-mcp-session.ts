import path from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

import { packageRoot } from "../paths.js";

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

const SETTING_PREFIXES = ["UCL_", "UNICOSM_", "MOODLE_", "PRIMO_", "PLAYWRIGHT_", "XDG_"];
const EXTRA_SYSTEM_KEYS = ["DISPLAY", "XAUTHORITY", "PROGRAMFILES(X86)", "NODE_EXTRA_CA_CERTS", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];
/** Secrets the helper needs (or a 0.4.x server's leftover settings) that the connector itself never does. */
const WITHHELD = /^(UCL_RELAY_|UCL_RUNTIME_TOKEN$|UCL_EGRESS_|UCL_ADMIN_)/;

/**
 * Environment for the connector process the helper starts: the SDK's minimal
 * system set, plus the connector's own settings (so container ENV and
 * UNICOSM_HOME reach it), minus the relay's secrets.
 */
export function connectorChildEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { ...getDefaultEnvironment() };
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || WITHHELD.test(key)) continue;
    const upper = key.toUpperCase();
    if (SETTING_PREFIXES.some((prefix) => upper.startsWith(prefix)) || EXTRA_SYSTEM_KEYS.includes(upper)) env[key] = value;
  }
  return env;
}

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
      args: this.launch.args ?? [path.join(packageRoot(), "dist", "index.js")],
      env: this.launch.env ?? connectorChildEnv(),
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

  async callTool(name: string, argumentsValue: Record<string, unknown>, options: { deadlineAt?: number } = {}): Promise<string> {
    const approvedName = assertProductionToolName(name);
    assertArgumentsWithinProductionLimit(argumentsValue);

    return this.enqueue(async () => {
      // Calls run one at a time: one that waited past the relay's deadline has no one waiting for it.
      const left = options.deadlineAt === undefined ? Infinity : options.deadlineAt - Date.now();
      if (left <= 0) throw new Error("Device response deadline exceeded while the call was waiting its turn.");
      const client = this.requireClient();
      // The SDK's default 60 s request timeout is shorter than the relay's
      // 90 s deadline; a cold call (browser launch, Moodle, Panopto, captions)
      // can need most of that budget.
      const result = await client.callTool(
        { name: approvedName, arguments: argumentsValue },
        { timeout: Math.max(1_000, Math.min(PRODUCTION_TOOL_DEADLINE_MS - 5_000, left)) },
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
