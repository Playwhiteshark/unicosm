import { DurableObject } from "cloudflare:workers";

import {
  decodeEgressFrame,
  type EgressFrame,
  EGRESS_FRAME_TYPE,
  encodeEgressFrame,
} from "../../src/hosted/egress-protocol.js";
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

/** Per-frame cap; SOCKS clients chunk TCP data well below this. */
const MAX_FRAME_BYTES = 1024 * 1024;

export class EgressTunnel extends DurableObject<RelayEnv> {
  private readonly wireIds = new WireIdAllocator();

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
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
    for (const client of this.liveSockets("client")) client.close(1013, "egress agent disconnected");
  }

  private liveSockets(role: EgressRole): WebSocket[] {
    return this.ctx.getWebSockets(role).filter((socket) => socket.readyState === 1);
  }

  private closeClientStreams(socket: WebSocket): void {
    closeOwnedClientStreams(socket, this.liveSockets("agent"));
  }
}

function roleFromPath(pathname: string): EgressRole | null {
  if (pathname === "/egress/agent" || pathname === "/admin/agent") return "agent";
  if (pathname === "/egress/client" || pathname === "/admin/client") return "client";
  return null;
}
