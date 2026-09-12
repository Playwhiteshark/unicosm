import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

export interface ChildMcpConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/**
 * Lazily starts an upstream MCP server and keeps one client connection alive.
 *
 * UCL Study Connector intentionally composes mature provider-specific MCPs
 * rather than duplicating their API/auth/download logic. Child processes are
 * started only when a tool backed by that provider is actually called.
 */
export class ChildMcpClient {
  private client: Client | undefined;
  private connectPromise: Promise<Client> | undefined;

  constructor(private readonly config: ChildMcpConfig) {}

  async listTools() {
    const client = await this.getClient();
    return client.listTools();
  }

  async callTool(name: string, args: Record<string, unknown> = {}) {
    const client = await this.getClient();
    return client.callTool({ name, arguments: args });
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.connectPromise = undefined;
    if (client) {
      await client.close();
    }
  }

  private async getClient(): Promise<Client> {
    if (this.client) return this.client;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.connect();
    try {
      this.client = await this.connectPromise;
      return this.client;
    } finally {
      this.connectPromise = undefined;
    }
  }

  private async connect(): Promise<Client> {
    const client = new Client(
      { name: `ucl-study-connector-${this.config.name}`, version: "0.1.0" },
      { capabilities: {} },
    );

    const transport = new StdioClientTransport({
      command: this.config.command,
      args: this.config.args ?? [],
      env: {
        ...getDefaultEnvironment(),
        ...(this.config.env ?? {}),
      },
      stderr: "inherit",
    });

    await client.connect(transport);
    return client;
  }
}

export function childFailure(provider: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `${provider} provider failed: ${message}`,
      },
    ],
  };
}
