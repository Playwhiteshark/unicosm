import { DurableObject } from "cloudflare:workers";

import {
  decodeEgressFrame,
  EGRESS_FRAME_TYPE,
  encodeEgressFrame,
} from "../../src/hosted/egress-protocol.js";

type EgressRole = "agent" | "client";

export class EgressTunnel extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade.", { status: 426 });
    }
    const role = roleFromPath(new URL(request.url).pathname);
    if (!role) return new Response("Unknown egress role.", { status: 404 });

    for (const existing of this.ctx.getWebSockets(role)) {
      if (existing.readyState === 1) existing.close(1012, "replaced by a new connection");
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role });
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

    const peers = this.liveSockets(role === "client" ? "agent" : "client");
    if (role === "client") {
      let frame;
      try {
        frame = decodeEgressFrame(message);
      } catch {
        socket.close(1002, "invalid egress frame");
        return;
      }
      if (frame.type === EGRESS_FRAME_TYPE.OPEN && peers.length === 0) {
        socket.send(encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN_FAIL, frame.streamId, "agent offline"));
        return;
      }
    }
    for (const peer of peers) peer.send(message);
  }

  webSocketClose(socket: WebSocket): void {
    this.handleDisconnect(socket);
  }

  webSocketError(socket: WebSocket): void {
    this.handleDisconnect(socket);
  }

  private handleDisconnect(socket: WebSocket): void {
    const role = (socket.deserializeAttachment() as { role?: unknown } | null)?.role;
    if (role !== "agent" || this.liveSockets("agent").length > 0) return;
    for (const client of this.liveSockets("client")) client.close(1013, "egress agent disconnected");
  }

  private liveSockets(role: EgressRole): WebSocket[] {
    return this.ctx.getWebSockets(role).filter((socket) => socket.readyState === 1);
  }
}

function roleFromPath(pathname: string): EgressRole | null {
  if (pathname === "/egress/agent" || pathname === "/admin/agent") return "agent";
  if (pathname === "/egress/client" || pathname === "/admin/client") return "client";
  return null;
}
