import {
  CLIENT_STREAM_ID_MAX,
  CLIENT_STREAM_ID_MIN,
  type EgressFrame,
  EGRESS_FRAME_TYPE,
  encodeEgressFrame,
} from "../../src/hosted/egress-protocol.js";

export { CLIENT_STREAM_ID_MAX, CLIENT_STREAM_ID_MIN };

export type ClientFrameDisposition = "forward" | "drop" | "close";

type ClientStreamAttachment = {
  role?: unknown;
  clientStreamIds?: unknown;
};

type AttachedSocket = {
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
};

type SendSocket = {
  send(message: string | ArrayBuffer | ArrayBufferView): void;
};

export function clientStreamIdAllowed(streamId: number): boolean {
  return Number.isInteger(streamId)
    && streamId >= CLIENT_STREAM_ID_MIN
    && streamId <= CLIENT_STREAM_ID_MAX;
}

export function rememberClientStream(socket: AttachedSocket, streamId: number): boolean {
  if (!clientStreamIdAllowed(streamId)) return false;
  const attachment = readAttachment(socket);
  const streamIds = readStreamIds(attachment);
  if (!streamIds.includes(streamId)) streamIds.push(streamId);
  socket.serializeAttachment({ ...attachment, clientStreamIds: streamIds });
  return true;
}

export function clientFrameDisposition(
  socket: AttachedSocket,
  frame: EgressFrame,
): ClientFrameDisposition {
  if (!clientStreamIdAllowed(frame.streamId)) return "close";
  if (frame.type === EGRESS_FRAME_TYPE.OPEN) {
    rememberClientStream(socket, frame.streamId);
    return "forward";
  }
  if (!clientOwnsStream(socket, frame.streamId)) return "drop";
  if (frame.type === EGRESS_FRAME_TYPE.CLOSE) forgetClientStream(socket, frame.streamId);
  return "forward";
}

export function clientOwnsStream(socket: AttachedSocket, streamId: number): boolean {
  return readStreamIds(readAttachment(socket)).includes(streamId);
}

export function forgetClientStream(socket: AttachedSocket, streamId: number): void {
  const attachment = readAttachment(socket);
  const streamIds = readStreamIds(attachment);
  if (!streamIds.includes(streamId)) return;
  socket.serializeAttachment({
    ...attachment,
    clientStreamIds: streamIds.filter((candidate) => candidate !== streamId),
  });
}

export function forgetClientStreamEverywhere(
  sockets: readonly AttachedSocket[],
  streamId: number,
): void {
  for (const socket of sockets) forgetClientStream(socket, streamId);
}

/**
 * Forgets exactly one client's streams and tells the agent to close only IDs
 * that haven't already been claimed by a replacement client. Relay-owned
 * /pi/* streams live in the disjoint high uint32 range and are never included.
 */
export function closeOwnedClientStreams(
  socket: AttachedSocket,
  clientSockets: readonly AttachedSocket[],
  agentSockets: readonly SendSocket[],
): number[] {
  const attachment = readAttachment(socket);
  const owned = readStreamIds(attachment).filter(clientStreamIdAllowed);
  socket.serializeAttachment({ ...attachment, clientStreamIds: [] });

  const closed: number[] = [];
  for (const streamId of owned) {
    const claimedByReplacement = clientSockets.some(
      (candidate) => candidate !== socket && clientOwnsStream(candidate, streamId),
    );
    if (claimedByReplacement) continue;
    const frame = encodeEgressFrame(EGRESS_FRAME_TYPE.CLOSE, streamId);
    for (const agent of agentSockets) agent.send(frame);
    closed.push(streamId);
  }
  return closed;
}

function readAttachment(socket: AttachedSocket): ClientStreamAttachment {
  const value = socket.deserializeAttachment();
  return value && typeof value === "object" ? value as ClientStreamAttachment : {};
}

function readStreamIds(attachment: ClientStreamAttachment): number[] {
  if (!Array.isArray(attachment.clientStreamIds)) return [];
  return attachment.clientStreamIds.filter(
    (value): value is number => typeof value === "number" && clientStreamIdAllowed(value),
  );
}
