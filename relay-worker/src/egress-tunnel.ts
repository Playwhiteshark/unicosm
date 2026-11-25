import { DurableObject } from "cloudflare:workers";

import {
  decodeEgressFrame,
  type EgressFrame,
  EGRESS_FRAME_TYPE,
  encodeEgressFrame,
} from "../../src/hosted/egress-protocol.js";
import {
  buildPiHttpRequest,
  parsePiHttpResponse,
  PI_HTTP_BODY_LIMIT,
  piShortcutPathAllowed,
} from "../../src/hosted/pi-shortcut-http.js";
import {
  CLIENT_STREAM_ID_MAX,
  closeOwnedClientStreams,
  EGRESS_CONNECTION_HEADER,
  newClientAttachment,
  readClientAttachment,
  routeAgentFrame,
  routeClientFrame,
  WireIdAllocator,
} from "./egress-client-streams.js";
import { accountStillAuthorized } from "./relay-accounts.js";
import type { RelayEnv } from "./relay-env.js";

type EgressRole = "agent" | "client";

const PI_STREAM_ID_MIN = CLIENT_STREAM_ID_MAX + 1;
const PI_STREAM_ID_MAX = 0xffff_ffff;
const PI_OPEN_TIMEOUT_MS = 10_000;
const PI_RESPONSE_TIMEOUT_MS = 15_000;
const PI_RESPONSE_HEADER_ALLOWANCE = 16 * 1024;
/** Per-frame cap; SOCKS clients chunk TCP data well below this. */
const MAX_FRAME_BYTES = 1024 * 1024;

type PiStream = {
  openSettled: boolean;
  responseSettled: boolean;
  chunks: Uint8Array[];
  byteLength: number;
  failure?: Error;
  resolveOpen: (opened: boolean) => void;
  resolveResponse: () => void;
  opened: Promise<boolean>;
  responseComplete: Promise<void>;
};

export class EgressTunnel extends DurableObject<RelayEnv> {
  private readonly piStreams = new Map<number, PiStream>();
  private nextPiStreamId = PI_STREAM_ID_MIN;
  private readonly wireIds = new WireIdAllocator();

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/pi/")) return await this.handlePiRequest(request, url);
      return new Response("Expected WebSocket upgrade.", { status: 426 });
    }
    const role = roleFromPath(new URL(request.url).pathname);
    if (!role) return new Response("Unknown egress role.", { status: 404 });

    // The Worker authenticated the token and set this; it is never client-chosen.
    const connection = request.headers.get(EGRESS_CONNECTION_HEADER) ?? "";
    if (role === "client" && !/^[a-z][a-z0-9_-]{1,31}$/.test(connection)) {
      return new Response("Unknown egress connection.", { status: 403 });
    }

    if (role === "agent") {
      this.failPiStreams(new Error("Pi agent was replaced."));
      for (const existing of this.ctx.getWebSockets("agent")) {
        if (existing.readyState === 1) existing.close(1012, "replaced by a new connection");
      }
      // The new agent has none of the old TCP streams: reset every runtime
      // client so it reconnects and reopens, instead of sending DATA into
      // streams that no longer exist.
      for (const existing of this.ctx.getWebSockets("client")) {
        const attachment = readClientAttachment(existing);
        if (attachment) existing.serializeAttachment({ ...attachment, streams: [] });
        if (existing.readyState === 1) existing.close(1013, "egress agent replaced");
      }
    } else {
      // A runtime reconnecting replaces only its own previous socket; other
      // accounts' clients and their streams are untouched.
      for (const existing of this.ctx.getWebSockets("client")) {
        if (readClientAttachment(existing)?.connection !== connection) continue;
        this.closeClientStreams(existing);
        if (existing.readyState === 1) existing.close(1012, "replaced by a new connection");
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment(role === "client" ? newClientAttachment(connection) : { role });
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === "string") {
      socket.close(1003, "binary frames required");
      return;
    }
    const role = (socket.deserializeAttachment() as { role?: unknown } | null)?.role;
    if (role !== "agent" && role !== "client") {
      socket.close(1008, "unknown connection role");
      return;
    }
    if (message.byteLength > MAX_FRAME_BYTES) {
      socket.close(1009, "egress frame too large");
      return;
    }

    let frame: EgressFrame;
    try {
      frame = decodeEgressFrame(message);
    } catch {
      socket.close(1002, "invalid egress frame");
      return;
    }

    if (role === "agent") {
      if (this.handlePiAgentFrame(frame)) return;
      // Deliver only to the socket that owns this wire stream; never broadcast.
      const route = routeAgentFrame(frame, this.liveSockets("client"));
      if (route.action === "deliver") route.socket.send(route.frame);
      else if (frame.type === EGRESS_FRAME_TYPE.DATA || frame.type === EGRESS_FRAME_TYPE.OPEN_OK) {
        // Stale frame for a stream nobody owns any more: tell the agent to drop it.
        if (frame.streamId <= CLIENT_STREAM_ID_MAX) socket.send(encodeEgressFrame(EGRESS_FRAME_TYPE.CLOSE, frame.streamId));
      }
      return;
    }

    const agents = this.liveSockets("agent");
    if (frame.type === EGRESS_FRAME_TYPE.OPEN) {
      const attachment = readClientAttachment(socket);
      if (!attachment || (attachment.connection !== "admin" && !accountStillAuthorized(this.env, attachment.connection))) {
        this.closeClientStreams(socket);
        socket.close(1008, "connection is no longer authorized");
        return;
      }
      if (agents.length === 0) {
        if (frame.streamId >= 1 && frame.streamId <= CLIENT_STREAM_ID_MAX) {
          socket.send(encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN_FAIL, frame.streamId, "agent offline"));
        } else {
          socket.close(1008, "stream ID is reserved by the relay");
        }
        return;
      }
    }
    const route = routeClientFrame(socket, frame, this.ctx.getWebSockets("client"), this.wireIds);
    if (route.action === "close") {
      this.closeClientStreams(socket);
      socket.close(1008, route.reason);
      return;
    }
    if (route.action === "reply") {
      socket.send(route.frame);
      return;
    }
    if (route.action === "drop") return;
    for (const agent of agents) agent.send(route.frame);
  }

  webSocketClose(socket: WebSocket): void {
    this.handleDisconnect(socket);
  }

  webSocketError(socket: WebSocket): void {
    this.handleDisconnect(socket);
  }

  private handleDisconnect(socket: WebSocket): void {
    const role = (socket.deserializeAttachment() as { role?: unknown } | null)?.role;
    if (role === "client") this.closeClientStreams(socket);
    if (role !== "agent" || this.liveSockets("agent").length > 0) return;
    this.failPiStreams(new Error("Pi agent disconnected."));
    for (const client of this.liveSockets("client")) client.close(1013, "egress agent disconnected");
  }

  private liveSockets(role: EgressRole): WebSocket[] {
    return this.ctx.getWebSockets(role).filter((socket) => socket.readyState === 1);
  }

  private closeClientStreams(socket: WebSocket): void {
    closeOwnedClientStreams(socket, this.liveSockets("agent"));
  }

  private async handlePiRequest(request: Request, url: URL): Promise<Response> {
    const path = url.pathname.slice("/pi".length);
    if (!piShortcutPathAllowed(path)) return jsonError("not found", 404);
    if (request.method !== "GET" && request.method !== "POST") {
      return jsonError("method not allowed", 405, { Allow: "GET, POST" });
    }

    const agent = this.liveSockets("agent")[0];
    if (!agent) return jsonError("pi offline", 503);

    let body: Uint8Array;
    try {
      body = await readBodyCapped(request, PI_HTTP_BODY_LIMIT);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return jsonError("request body too large", 413);
      throw error;
    }

    let wireRequest: Uint8Array;
    try {
      const authorization = request.headers.get("Authorization") ?? undefined;
      const shutdownToken = request.headers.get("X-Shutdown-Token") ?? undefined;
      const contentType = request.headers.get("Content-Type") ?? undefined;
      wireRequest = buildPiHttpRequest({
        method: request.method,
        pathAndQuery: `${path}${url.search}`,
        ...(authorization ? { authorization } : {}),
        ...(shutdownToken ? { shutdownToken } : {}),
        ...(contentType ? { contentType } : {}),
        body,
      });
    } catch {
      return jsonError("invalid request", 400);
    }

    const streamId = this.allocatePiStreamId();
    const stream = createPiStream();
    this.piStreams.set(streamId, stream);
    try {
      agent.send(encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN, streamId, "127.0.0.1:8765"));
      const opened = await withTimeout(stream.opened, PI_OPEN_TIMEOUT_MS, "Pi open timed out.");
      if (!opened) return jsonError("pi connection failed", 502);

      agent.send(encodeEgressFrame(EGRESS_FRAME_TYPE.DATA, streamId, wireRequest));
      await withTimeout(stream.responseComplete, PI_RESPONSE_TIMEOUT_MS, "Pi response timed out.");
      if (stream.failure) throw stream.failure;

      const raw = concatBytes(stream.chunks, stream.byteLength);
      const parsed = parsePiHttpResponse(raw);
      const headers = new Headers({ "Cache-Control": "no-store" });
      if (parsed.contentType) headers.set("Content-Type", parsed.contentType);
      const responseBody = new ArrayBuffer(parsed.body.byteLength);
      new Uint8Array(responseBody).set(parsed.body);
      return new Response(responseBody, { status: parsed.status, headers });
    } catch (error) {
      const timedOut = error instanceof Error && error.message.endsWith("timed out.");
      return jsonError(timedOut ? "pi timeout" : "invalid pi response", timedOut ? 504 : 502);
    } finally {
      this.piStreams.delete(streamId);
      if (agent.readyState === 1) agent.send(encodeEgressFrame(EGRESS_FRAME_TYPE.CLOSE, streamId));
    }
  }

  private handlePiAgentFrame(frame: EgressFrame): boolean {
    const stream = this.piStreams.get(frame.streamId);
    if (!stream) return false;

    if (frame.type === EGRESS_FRAME_TYPE.OPEN_OK || frame.type === EGRESS_FRAME_TYPE.OPEN_FAIL) {
      if (!stream.openSettled) {
        stream.openSettled = true;
        stream.resolveOpen(frame.type === EGRESS_FRAME_TYPE.OPEN_OK);
      }
      return true;
    }
    if (frame.type === EGRESS_FRAME_TYPE.DATA) {
      if (stream.responseSettled) return true;
      stream.byteLength += frame.payload.byteLength;
      if (stream.byteLength > PI_HTTP_BODY_LIMIT + PI_RESPONSE_HEADER_ALLOWANCE) {
        stream.failure = new Error("Pi response exceeded its bounded wire size.");
        stream.responseSettled = true;
        stream.resolveResponse();
        return true;
      }
      stream.chunks.push(frame.payload);
      return true;
    }
    if (frame.type === EGRESS_FRAME_TYPE.CLOSE) {
      if (!stream.openSettled) {
        stream.openSettled = true;
        stream.resolveOpen(false);
      }
      if (!stream.responseSettled) {
        stream.responseSettled = true;
        stream.resolveResponse();
      }
      return true;
    }
    return true;
  }

  private failPiStreams(error: Error): void {
    for (const stream of this.piStreams.values()) {
      stream.failure = error;
      if (!stream.openSettled) {
        stream.openSettled = true;
        stream.resolveOpen(false);
      }
      if (!stream.responseSettled) {
        stream.responseSettled = true;
        stream.resolveResponse();
      }
    }
  }

  private allocatePiStreamId(): number {
    for (let attempts = 0; attempts <= PI_STREAM_ID_MAX - PI_STREAM_ID_MIN; attempts += 1) {
      const candidate = this.nextPiStreamId;
      this.nextPiStreamId = candidate === PI_STREAM_ID_MAX ? PI_STREAM_ID_MIN : candidate + 1;
      if (!this.piStreams.has(candidate)) return candidate;
    }
    throw new Error("No relay-owned stream IDs are available.");
  }
}

function createPiStream(): PiStream {
  let resolveOpen!: (opened: boolean) => void;
  let resolveResponse!: () => void;
  const opened = new Promise<boolean>((resolve) => { resolveOpen = resolve; });
  const responseComplete = new Promise<void>((resolve) => { resolveResponse = resolve; });
  return {
    openSettled: false,
    responseSettled: false,
    chunks: [],
    byteLength: 0,
    resolveOpen,
    resolveResponse,
    opened,
    responseComplete,
  };
}

async function readBodyCapped(request: Request, limit: number): Promise<Uint8Array> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (/^(0|[1-9][0-9]*)$/.test(declared) ? Number(declared) > limit : true)) {
    throw new RequestBodyTooLargeError();
  }
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    byteLength += value.byteLength;
    if (byteLength > limit) {
      await reader.cancel();
      throw new RequestBodyTooLargeError();
    }
    chunks.push(value);
  }
  return concatBytes(chunks, byteLength);
}

function concatBytes(chunks: Uint8Array[], byteLength: number): Uint8Array {
  const result = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function jsonError(error: string, status: number, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ error }), { status, headers });
}

class RequestBodyTooLargeError extends Error {}

function roleFromPath(pathname: string): EgressRole | null {
  if (pathname === "/egress/agent" || pathname === "/admin/agent") return "agent";
  if (pathname === "/egress/client" || pathname === "/admin/client") return "client";
  return null;
}
