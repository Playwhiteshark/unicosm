import { DurableObject } from "cloudflare:workers";

export type DeviceToolCall = {
  type: "tool_call";
  requestId: string;
  tool: string;
  arguments: Record<string, unknown>;
  deadlineMs: number;
};

export type DeviceToolResult =
  | { type: "tool_result"; requestId: string; ok: true; content: string }
  | { type: "tool_result"; requestId: string; ok: false; error: string };

type PendingCall = {
  resolve: (result: DeviceToolResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class DeviceSession extends DurableObject<Env> {
  private readonly pending = new Map<string, PendingCall>();

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade.", { status: 400 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, ["device"]);
    server.serializeAttachment({ role: "device" });

    return new Response(null, { status: 101, webSocket: client });
  }

  /** Whether exactly one computer helper is connected right now. */
  async online(): Promise<boolean> {
    return this.ctx.getWebSockets("device").filter((socket) => socket.readyState === 1).length === 1;
  }

  async forward(call: DeviceToolCall): Promise<DeviceToolResult> {
    if (this.pending.has(call.requestId)) {
      return failure(call.requestId, "Duplicate request is already pending.");
    }

    const sockets = this.ctx.getWebSockets("device").filter((socket) => socket.readyState === 1);
    if (sockets.length !== 1) {
      return failure(call.requestId, "Paired device is offline or has an invalid session count.");
    }

    const socket = sockets[0];
    if (!socket) return failure(call.requestId, "Paired device is offline.");

    return await new Promise<DeviceToolResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(call.requestId);
        resolve(failure(call.requestId, "Device response deadline exceeded."));
      }, call.deadlineMs);

      this.pending.set(call.requestId, { resolve, timer });
      try {
        socket.send(JSON.stringify(call));
      } catch {
        clearTimeout(timer);
        this.pending.delete(call.requestId);
        resolve(failure(call.requestId, "Failed to send request to paired device."));
      }
    });
  }

  webSocketMessage(_socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (!isDeviceToolResult(parsed)) return;

    const pending = this.pending.get(parsed.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(parsed.requestId);
    pending.resolve(parsed);
  }

  webSocketClose(_socket: WebSocket): void {
    this.failAllPending("Paired device disconnected before returning a result.");
  }

  webSocketError(_socket: WebSocket): void {
    this.failAllPending("Paired device connection failed.");
  }

  private failAllPending(error: string): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve(failure(requestId, error));
    }
    this.pending.clear();
  }
}

function failure(requestId: string, error: string): DeviceToolResult {
  return { type: "tool_result", requestId, ok: false, error };
}

function isDeviceToolResult(value: unknown): value is DeviceToolResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.type !== "tool_result" || typeof record.requestId !== "string" || typeof record.ok !== "boolean") {
    return false;
  }
  return record.ok
    ? typeof record.content === "string"
    : typeof record.error === "string";
}
