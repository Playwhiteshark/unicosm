import {
  PRODUCTION_TOOL_DEADLINE_MS,
  assertArgumentsWithinProductionLimit,
  assertProductionToolName,
  type ProductionToolName,
} from "./production-tool-policy.js";

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export type RelayToolCall = {
  type: "tool_call";
  requestId: string;
  tool: ProductionToolName;
  arguments: Record<string, unknown>;
  deadlineMs: number;
};

export type RelayToolSuccess = {
  type: "tool_result";
  requestId: string;
  ok: true;
  content: string;
};

export type RelayToolFailure = {
  type: "tool_result";
  requestId: string;
  ok: false;
  error: string;
};

export type RelayToolResult = RelayToolSuccess | RelayToolFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseRelayToolCall(value: unknown): RelayToolCall {
  if (!isRecord(value) || value.type !== "tool_call") {
    throw new Error("Invalid relay tool-call envelope.");
  }
  if (typeof value.requestId !== "string" || !REQUEST_ID_PATTERN.test(value.requestId)) {
    throw new Error("Relay requestId must be 16-128 URL-safe characters.");
  }
  if (typeof value.tool !== "string") {
    throw new Error("Relay tool-call envelope is missing a tool name.");
  }
  const tool = assertProductionToolName(value.tool);
  if (!isRecord(value.arguments)) {
    throw new Error("Relay tool arguments must be a JSON object.");
  }
  assertArgumentsWithinProductionLimit(value.arguments);

  if (!Number.isInteger(value.deadlineMs) || typeof value.deadlineMs !== "number") {
    throw new Error("Relay deadlineMs must be an integer.");
  }
  if (value.deadlineMs < 1 || value.deadlineMs > PRODUCTION_TOOL_DEADLINE_MS) {
    throw new Error(`Relay deadlineMs must be between 1 and ${PRODUCTION_TOOL_DEADLINE_MS}.`);
  }

  return {
    type: "tool_call",
    requestId: value.requestId,
    tool,
    arguments: value.arguments,
    deadlineMs: value.deadlineMs,
  };
}

export function relaySuccess(requestId: string, content: string): RelayToolSuccess {
  return { type: "tool_result", requestId, ok: true, content };
}

export function relayFailure(requestId: string, error: string): RelayToolFailure {
  return { type: "tool_result", requestId, ok: false, error };
}
