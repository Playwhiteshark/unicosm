import {
  CLIENT_STREAM_ID_MAX,
  CLIENT_STREAM_ID_MIN,
  type EgressFrame,
  EGRESS_FRAME_TYPE,
  encodeEgressFrame,
} from "../../src/hosted/egress-protocol.js";

export { CLIENT_STREAM_ID_MAX, CLIENT_STREAM_ID_MIN };

/**
 * Multiplexes several authenticated runtime client sockets over the single
 * home egress agent without changing the agent's wire format.
 *
 * Each client picks its own client-local stream IDs (low uint32 range). The
 * relay assigns every stream a relay-unique wire ID in the same low range and
 * rewrites OPEN/DATA/CLOSE frames in both directions, so two runtimes that
 * both open local stream 7 never collide and agent responses reach only the
 * socket that owns the stream. Mappings live in each socket's hibernation
 * attachment, so they survive Durable Object hibernation. Relay-owned /pi/*
 * streams keep the disjoint high range and never appear here.
 */

export const MAX_STREAMS_PER_CLIENT = 128;

/** Set by the Worker after token authentication; any client-sent copy is stripped. */
export const EGRESS_CONNECTION_HEADER = "X-UCL-Egress-Connection";

export type ClientAttachment = {
  role: "client";
  /** Opaque connection identity (account ID) set by the Worker, never by the client. */
  connection: string;
  /** [clientLocalId, wireId] pairs. */
  streams: Array<[number, number]>;
};

export type AttachedSocket = {
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
};

export type SendSocket = {
  send(message: string | ArrayBuffer | ArrayBufferView): void;
};

export type ClientRoute =
  | { action: "forward"; frame: Uint8Array }
  | { action: "reply"; frame: Uint8Array }
  | { action: "drop" }
  | { action: "close"; reason: string };

export type AgentRoute<S extends AttachedSocket> =
  | { action: "deliver"; socket: S; frame: Uint8Array }
  | { action: "drop" };

export class WireIdAllocator {
  constructor(private next: number = CLIENT_STREAM_ID_MIN) {}

  allocate(inUse: ReadonlySet<number>): number {
    const span = CLIENT_STREAM_ID_MAX - CLIENT_STREAM_ID_MIN + 1;
    for (let attempts = 0; attempts < span; attempts += 1) {
      const candidate = this.next;
      this.next = candidate === CLIENT_STREAM_ID_MAX ? CLIENT_STREAM_ID_MIN : candidate + 1;
      if (!inUse.has(candidate)) return candidate;
    }
    throw new Error("No relay wire stream IDs are available.");
  }
}

export function clientStreamIdAllowed(streamId: number): boolean {
  return Number.isInteger(streamId)
    && streamId >= CLIENT_STREAM_ID_MIN
    && streamId <= CLIENT_STREAM_ID_MAX;
}

export function newClientAttachment(connection: string): ClientAttachment {
  return { role: "client", connection, streams: [] };
}

export function readClientAttachment(socket: AttachedSocket): ClientAttachment | null {
  const value = socket.deserializeAttachment();
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.role !== "client" || typeof record.connection !== "string") return null;
  const streams = Array.isArray(record.streams)
    ? record.streams.filter((pair): pair is [number, number] => Array.isArray(pair)
      && pair.length === 2
      && clientStreamIdAllowed(pair[0])
      && clientStreamIdAllowed(pair[1]))
    : [];
  return { role: "client", connection: record.connection, streams };
}

export function wireIdsInUse(sockets: readonly AttachedSocket[]): Set<number> {
  const ids = new Set<number>();
  for (const socket of sockets) {
    for (const [, wire] of readClientAttachment(socket)?.streams ?? []) ids.add(wire);
  }
  return ids;
}

/** Route one frame a runtime client sent toward the agent. */
export function routeClientFrame(
  socket: AttachedSocket,
  frame: EgressFrame,
  allClients: readonly AttachedSocket[],
  allocator: WireIdAllocator,
  maxStreams: number = MAX_STREAMS_PER_CLIENT,
): ClientRoute {
  const attachment = readClientAttachment(socket);
  if (!attachment) return { action: "close", reason: "unknown connection" };
  if (!clientStreamIdAllowed(frame.streamId)) return { action: "close", reason: "stream ID is reserved by the relay" };

  const existing = attachment.streams.find(([local]) => local === frame.streamId);
  if (frame.type === EGRESS_FRAME_TYPE.OPEN) {
    if (existing) return { action: "close", reason: "duplicate stream ID" };
    if (attachment.streams.length >= maxStreams) {
      return { action: "reply", frame: encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN_FAIL, frame.streamId, "stream limit") };
    }
    const wire = allocator.allocate(wireIdsInUse(allClients));
    attachment.streams.push([frame.streamId, wire]);
    socket.serializeAttachment(attachment);
    return { action: "forward", frame: encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN, wire, frame.payload) };
  }
  if (frame.type !== EGRESS_FRAME_TYPE.DATA && frame.type !== EGRESS_FRAME_TYPE.CLOSE) {
    return { action: "close", reason: "unexpected frame type from client" };
  }
  // Late DATA/CLOSE for a stream the agent already closed: drop quietly.
  if (!existing) return { action: "drop" };
  const wire = existing[1];
  if (frame.type === EGRESS_FRAME_TYPE.CLOSE) {
    attachment.streams = attachment.streams.filter(([local]) => local !== frame.streamId);
    socket.serializeAttachment(attachment);
  }
  return { action: "forward", frame: encodeEgressFrame(frame.type, wire, frame.payload) };
}

/** Route one agent frame (client range) to exactly the socket that owns it. */
export function routeAgentFrame<S extends AttachedSocket>(
  frame: EgressFrame,
  clients: readonly S[],
): AgentRoute<S> {
  if (!clientStreamIdAllowed(frame.streamId)) return { action: "drop" };
  if (frame.type === EGRESS_FRAME_TYPE.OPEN) return { action: "drop" };
  for (const socket of clients) {
    const attachment = readClientAttachment(socket);
    if (!attachment) continue;
    const pair = attachment.streams.find(([, wire]) => wire === frame.streamId);
    if (!pair) continue;
    if (frame.type === EGRESS_FRAME_TYPE.OPEN_FAIL || frame.type === EGRESS_FRAME_TYPE.CLOSE) {
      attachment.streams = attachment.streams.filter(([, wire]) => wire !== frame.streamId);
      socket.serializeAttachment(attachment);
    }
    return { action: "deliver", socket, frame: encodeEgressFrame(frame.type, pair[0], frame.payload) };
  }
  return { action: "drop" };
}

/** Close only the streams this client owns; returns the wire IDs closed. */
export function closeOwnedClientStreams(
  socket: AttachedSocket,
  agentSockets: readonly SendSocket[],
): number[] {
  const attachment = readClientAttachment(socket);
  if (!attachment) return [];
  const wires = attachment.streams.map(([, wire]) => wire);
  attachment.streams = [];
  socket.serializeAttachment(attachment);
  for (const wire of wires) {
    const frame = encodeEgressFrame(EGRESS_FRAME_TYPE.CLOSE, wire);
    for (const agent of agentSockets) agent.send(frame);
  }
  return wires;
}
