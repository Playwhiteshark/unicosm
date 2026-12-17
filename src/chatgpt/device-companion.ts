import "../load-settings.js";

import path from "node:path";
import { fileURLToPath } from "node:url";

import WebSocket, { type RawData } from "ws";

import { ProductionMcpSession } from "./production-mcp-session.js";
import { splitMissingTools } from "./production-tool-policy.js";
import type { CompanionToolExecutor } from "./relay-companion-handler.js";
import {
  parseRelayToolCall,
  relayFailure,
  relaySuccess,
  type RelayToolResult,
} from "./relay-protocol.js";

const DEFAULT_RECONNECT_MIN_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 30_000;
const MAX_ERROR_CHARS = 500;

export type DeviceCompanionConfig = {
  relayUrl: string;
  accountId: string;
  deviceToken: string;
  reconnectMinMs: number;
  reconnectMaxMs: number;
};

export function loadDeviceCompanionConfig(env: NodeJS.ProcessEnv = process.env): DeviceCompanionConfig {
  const relayUrl = requiredEnv(env, "UCL_RELAY_WS_URL");
  const accountId = requiredEnv(env, "UCL_RELAY_ACCOUNT_ID");
  const deviceToken = requiredEnv(env, "UCL_RELAY_DEVICE_TOKEN");

  const parsedUrl = new URL(relayUrl);
  const isSecure = parsedUrl.protocol === "wss:";
  const isLocalDevelopment = parsedUrl.protocol === "ws:"
    && (parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost");
  if (!isSecure && !isLocalDevelopment) {
    throw new Error("UCL_RELAY_WS_URL must use wss://, except ws://localhost/127.0.0.1 for local development.");
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) {
    throw new Error("UCL_RELAY_ACCOUNT_ID must be 1-128 URL-safe characters.");
  }

  return {
    relayUrl: parsedUrl.toString(),
    accountId,
    deviceToken,
    reconnectMinMs: DEFAULT_RECONNECT_MIN_MS,
    reconnectMaxMs: DEFAULT_RECONNECT_MAX_MS,
  };
}

export type CompanionSession = Pick<ProductionMcpSession, "connect" | "auditTools" | "callTool" | "close">;

export function toolNotSwitchedOnMessage(tool: string): string {
  return `${tool} is not switched on for this university/profile.`;
}

/**
 * Wrap the local executor so calls for approved tools that this connector
 * does not offer (an optional module that is off) fail with a clear message
 * instead of reaching the local server.
 */
export function gateUnavailableTools(
  executor: CompanionToolExecutor,
  unavailable: () => ReadonlySet<string>,
): CompanionToolExecutor {
  return {
    async callTool(name, argumentsValue, options) {
      if (unavailable().has(name)) throw new Error(toolNotSwitchedOnMessage(name));
      return await executor.callTool(name, argumentsValue, options);
    },
  };
}

export class DeviceCompanion {
  private readonly executor: CompanionToolExecutor;
  private unavailableTools: ReadonlySet<string> = new Set();
  private socket: WebSocket | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private reconnectAttempt = 0;
  private stopping = false;

  constructor(
    private readonly config: DeviceCompanionConfig,
    private readonly session: CompanionSession = new ProductionMcpSession(),
  ) {
    this.executor = gateUnavailableTools(session, () => this.unavailableTools);
  }

  async start(): Promise<void> {
    await this.session.connect();
    const audit = await this.session.auditTools();
    const missing = splitMissingTools(audit.missing);
    if (missing.core.length > 0) {
      await this.session.close();
      throw new Error(`Local connector is missing required tools: ${missing.core.join(", ")}`);
    }
    if (missing.optional.length > 0) {
      console.error(
        `UCL Study Companion: not switched on for this university/profile, calls will be refused: ${missing.optional.join(", ")}.`,
      );
    }
    this.unavailableTools = new Set(missing.optional);
    this.openSocket();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;

    const socket = this.socket;
    this.socket = undefined;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      socket.close(1000, "companion stopping");
    }
    await this.session.close();
  }

  private openSocket(): void {
    if (this.stopping) return;

    const socket = new WebSocket(this.config.relayUrl, {
      headers: {
        Authorization: `Bearer ${this.config.deviceToken}`,
        "x-ucl-account": this.config.accountId,
      },
    });
    this.socket = socket;

    socket.on("open", () => {
      if (socket !== this.socket) return;
      this.reconnectAttempt = 0;
      console.error(`UCL Study Companion connected to relay ${safeRelayLabel(this.config.relayUrl)}.`);
    });

    socket.on("message", (data) => {
      void this.handleSocketMessage(socket, data);
    });

    socket.on("close", () => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      if (!this.stopping) this.scheduleReconnect();
    });

    socket.on("error", () => {
      if (socket === this.socket) {
        console.error("UCL Study Companion relay connection error; waiting for reconnect.");
      }
    });
  }

  private async handleSocketMessage(socket: WebSocket, data: RawData): Promise<void> {
    const result = await processRelayFrame(data, this.executor);
    if (!result) return;
    if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(result));
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.stopping) return;
    const exponential = this.config.reconnectMinMs * (2 ** this.reconnectAttempt);
    const delay = Math.min(exponential, this.config.reconnectMaxMs);
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 30);
    console.error(`UCL Study Companion relay disconnected; retrying in ${delay} ms.`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.openSocket();
    }, delay);
  }
}

export async function processRelayFrame(
  data: RawData | string,
  executor: CompanionToolExecutor,
): Promise<RelayToolResult | null> {
  const text = typeof data === "string" ? data : rawDataToText(data);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    console.error("UCL Study Companion ignored malformed relay JSON.");
    return null;
  }

  const requestId = extractSafeRequestId(parsed);
  try {
    const call = parseRelayToolCall(parsed);
    const content = await executor.callTool(call.tool, call.arguments, { deadlineAt: Date.now() + call.deadlineMs });
    return relaySuccess(call.requestId, content);
  } catch (error) {
    if (!requestId) {
      console.error("UCL Study Companion ignored an invalid relay envelope without a usable request id.");
      return null;
    }
    return relayFailure(requestId, sanitizeCompanionError(error));
  }
}

function rawDataToText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

function extractSafeRequestId(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const requestId = (value as Record<string, unknown>).requestId;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(requestId)) return null;
  return requestId;
}

function sanitizeCompanionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.replace(/[\r\n\t]+/g, " ").trim();
  return (normalized || "Local companion tool call failed.").slice(0, MAX_ERROR_CHARS);
}

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function safeRelayLabel(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
}

export async function main(): Promise<void> {
  const companion = new DeviceCompanion(loadDeviceCompanionConfig());
  await companion.start();

  const shutdown = (signal: string) => {
    console.error(`UCL Study Companion received ${signal}; stopping.`);
    void companion.stop().finally(() => process.exit(0));
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main().catch((error: unknown) => {
    console.error(`UCL Study Companion failed: ${sanitizeCompanionError(error)}`);
    process.exitCode = 1;
  });
}
