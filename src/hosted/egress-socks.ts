import net, { type Server, type Socket } from "node:net";

import WebSocket from "ws";

import {
  CLIENT_STREAM_ID_MAX,
  decodeEgressFrame,
  EGRESS_FRAME_TYPE,
  egressRouteViaHome,
  encodeEgressFrame,
} from "./egress-protocol.js";

const OPEN_TIMEOUT_MS = 15_000;
const WS_HIGH_WATER_BYTES = 1 * 1024 * 1024;

type PendingOpen = {
  resolve: (opened: boolean) => void;
  timer: NodeJS.Timeout;
};

type TunnelStream = {
  socket: Socket;
  closed: boolean;
};

export type EgressSocksOptions = {
  tunnelUrl: string;
  runtimeToken: string;
  host?: string;
  port?: number;
  openTimeoutMs?: number;
};

export class EgressSocksServer {
  private readonly host: string;
  private readonly port: number;
  private readonly openTimeoutMs: number;
  private readonly pending = new Map<number, PendingOpen>();
  private readonly streams = new Map<number, TunnelStream>();
  private readonly clients = new Set<Socket>();
  private server: Server | undefined;
  private ws: WebSocket | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private reconnectDelayMs = 1_000;
  private nextStreamId = 1;
  private stopping = false;

  constructor(private readonly options: EgressSocksOptions) {
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 1080;
    this.openTimeoutMs = options.openTimeoutMs ?? OPEN_TIMEOUT_MS;
  }

  get address(): { host: string; port: number } | undefined {
    const address = this.server?.address();
    if (!address || typeof address === "string") return undefined;
    return { host: address.address, port: address.port };
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.stopping = false;
    this.server = net.createServer((socket) => {
      this.clients.add(socket);
      socket.once("close", () => this.clients.delete(socket));
      void this.handleClient(socket);
    });
    await new Promise<void>((resolve, reject) => {
      const server = this.server!;
      const onError = (error: Error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.port, this.host);
    });
    this.connectTunnel();
  }

  async close(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) ws.close(1000, "runtime stopping");
    this.failTunnelStreams();
    for (const client of this.clients) client.destroy();
    this.clients.clear();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private connectTunnel(): void {
    if (this.stopping || this.ws) return;
    const ws = new WebSocket(this.options.tunnelUrl, {
      headers: { Authorization: `Bearer ${this.options.runtimeToken}` },
    });
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.on("open", () => {
      this.reconnectDelayMs = 1_000;
    });
    ws.on("message", (data, isBinary) => {
      if (!isBinary) return;
      try {
        this.handleTunnelFrame(data as Buffer | ArrayBuffer);
      } catch {
        ws.close(1002, "invalid frame");
      }
    });
    ws.on("error", () => {
      // The close event owns cleanup and reconnect scheduling.
    });
    ws.on("close", () => {
      if (this.ws === ws) this.ws = undefined;
      this.failTunnelStreams();
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, 60_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connectTunnel();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private handleTunnelFrame(data: ArrayBuffer | ArrayBufferView): void {
    const frame = decodeEgressFrame(data);
    if (frame.type === EGRESS_FRAME_TYPE.OPEN_OK || frame.type === EGRESS_FRAME_TYPE.OPEN_FAIL) {
      const pending = this.pending.get(frame.streamId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(frame.streamId);
      pending.resolve(frame.type === EGRESS_FRAME_TYPE.OPEN_OK);
      return;
    }
    const stream = this.streams.get(frame.streamId);
    if (!stream) return;
    if (frame.type === EGRESS_FRAME_TYPE.DATA) {
      if (!stream.socket.destroyed) stream.socket.write(frame.payload);
      return;
    }
    if (frame.type === EGRESS_FRAME_TYPE.CLOSE) {
      stream.closed = true;
      this.streams.delete(frame.streamId);
      stream.socket.end();
    }
  }

  private async openTunnel(socket: Socket, host: string, port: number): Promise<number | undefined> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return undefined;
    const streamId = this.allocateStreamId();
    const opened = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(streamId);
        resolve(false);
      }, this.openTimeoutMs);
      timer.unref?.();
      this.pending.set(streamId, { resolve, timer });
    });
    try {
      await this.sendFrame(encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN, streamId, `${host}:${port}`));
    } catch {
      const pending = this.pending.get(streamId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(streamId);
        pending.resolve(false);
      }
    }
    if (!await opened) {
      if (this.ws?.readyState === WebSocket.OPEN) void this.sendFrame(encodeEgressFrame(EGRESS_FRAME_TYPE.CLOSE, streamId));
      return undefined;
    }
    this.streams.set(streamId, { socket, closed: false });
    return streamId;
  }

  private async sendFrame(frame: Uint8Array): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error("Egress tunnel is offline.");
    while (ws.bufferedAmount > WS_HIGH_WATER_BYTES) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (ws.readyState !== WebSocket.OPEN) throw new Error("Egress tunnel disconnected.");
    }
    await new Promise<void>((resolve, reject) => ws.send(frame, { binary: true }, (error) => error ? reject(error) : resolve()));
  }

  private async handleClient(socket: Socket): Promise<void> {
    socket.on("error", () => undefined);
    try {
      const reader = new SocketReader(socket);
      const greeting = await reader.read(2);
      if (greeting[0] !== 5) throw new SocksFailure(1);
      const methods = await reader.read(greeting[1] ?? 0);
      if (!methods.includes(0)) {
        socket.end(Buffer.from([5, 0xff]));
        return;
      }
      socket.write(Buffer.from([5, 0]));

      const request = await reader.read(4);
      if (request[0] !== 5 || request[2] !== 0) throw new SocksFailure(1);
      if (request[1] !== 1) throw new SocksFailure(7);
      const host = await readSocksHost(reader, request[3]);
      const portBytes = await reader.read(2);
      const port = portBytes.readUInt16BE(0);
      let streamId: number | undefined;
      if (egressRouteViaHome(host, port)) streamId = await this.openTunnel(socket, host, port);
      if (streamId !== undefined) {
        socket.write(successReply(socket));
        this.pipeTunnel(streamId, socket);
      } else {
        await this.pipeDirect(socket, host, port);
      }
    } catch (error) {
      const reply = error instanceof SocksFailure ? error.reply : 1;
      if (!socket.destroyed) socket.end(failureReply(reply));
    }
  }

  private pipeTunnel(streamId: number, socket: Socket): void {
    const close = () => {
      const stream = this.streams.get(streamId);
      if (!stream) return;
      this.streams.delete(streamId);
      if (!stream.closed && this.ws?.readyState === WebSocket.OPEN) {
        void this.sendFrame(encodeEgressFrame(EGRESS_FRAME_TYPE.CLOSE, streamId));
      }
    };
    socket.on("data", (chunk: Buffer) => {
      socket.pause();
      void this.sendFrame(encodeEgressFrame(EGRESS_FRAME_TYPE.DATA, streamId, chunk))
        .catch(() => socket.destroy())
        .finally(() => { if (!socket.destroyed) socket.resume(); });
    });
    socket.once("end", close);
    socket.once("close", close);
    socket.resume();
  }

  private async pipeDirect(socket: Socket, host: string, port: number): Promise<void> {
    const upstream = net.createConnection({ host, port });
    await new Promise<void>((resolve, reject) => {
      const connected = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(new SocksFailure(5)); };
      const cleanup = () => {
        upstream.off("connect", connected);
        upstream.off("error", failed);
      };
      upstream.once("connect", connected);
      upstream.once("error", failed);
    }).catch((error: unknown) => {
      upstream.destroy();
      throw error;
    });
    upstream.on("error", () => socket.destroy());
    socket.write(successReply(upstream));
    socket.pipe(upstream);
    upstream.pipe(socket);
  }

  private failTunnelStreams(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    this.pending.clear();
    for (const stream of this.streams.values()) stream.socket.destroy();
    this.streams.clear();
  }

  private allocateStreamId(): number {
    for (let attempts = 0; attempts < CLIENT_STREAM_ID_MAX; attempts += 1) {
      const candidate = this.nextStreamId;
      this.nextStreamId = candidate === CLIENT_STREAM_ID_MAX ? 1 : candidate + 1;
      if (!this.pending.has(candidate) && !this.streams.has(candidate)) return candidate;
    }
    throw new Error("No egress stream IDs are available.");
  }
}

class SocketReader {
  constructor(private readonly socket: Socket) {
    socket.pause();
  }

  async read(length: number): Promise<Buffer> {
    if (length < 0 || length > 65_535) throw new SocksFailure(1);
    while (this.socket.readableLength < length) {
      if (this.socket.destroyed || !this.socket.readable) throw new SocksFailure(1);
      await new Promise<void>((resolve, reject) => {
        const readable = () => { cleanup(); resolve(); };
        const closed = () => { cleanup(); reject(new SocksFailure(1)); };
        const cleanup = () => {
          this.socket.off("readable", readable);
          this.socket.off("close", closed);
          this.socket.off("end", closed);
        };
        this.socket.once("readable", readable);
        this.socket.once("close", closed);
        this.socket.once("end", closed);
      });
    }
    return this.socket.read(length) as Buffer;
  }
}

class SocksFailure extends Error {
  constructor(readonly reply: number) {
    super(`SOCKS failure ${reply}.`);
  }
}

async function readSocksHost(reader: SocketReader, atyp: number | undefined): Promise<string> {
  if (atyp === 1) {
    const value = await reader.read(4);
    return [...value].join(".");
  }
  if (atyp === 3) {
    const length = (await reader.read(1))[0] ?? 0;
    if (length === 0) throw new SocksFailure(8);
    return (await reader.read(length)).toString("utf8");
  }
  if (atyp === 4) return formatIpv6(await reader.read(16));
  throw new SocksFailure(8);
}

function formatIpv6(bytes: Buffer): string {
  const groups: string[] = [];
  for (let index = 0; index < 16; index += 2) groups.push(bytes.readUInt16BE(index).toString(16));
  return groups.join(":");
}

function successReply(socket: Socket): Buffer {
  const address = socket.localAddress;
  const port = socket.localPort ?? 0;
  if (address && net.isIPv6(address)) {
    return Buffer.concat([Buffer.from([5, 0, 0, 4]), ipv6Bytes(address), portBytes(port)]);
  }
  const octets = address && net.isIPv4(address) ? address.split(".").map(Number) : [0, 0, 0, 0];
  return Buffer.from([5, 0, 0, 1, ...octets, (port >> 8) & 0xff, port & 0xff]);
}

function failureReply(reply: number): Buffer {
  return Buffer.from([5, reply, 0, 1, 0, 0, 0, 0, 0, 0]);
}

function portBytes(port: number): Buffer {
  return Buffer.from([(port >> 8) & 0xff, port & 0xff]);
}

function ipv6Bytes(address: string): Buffer {
  const output = Buffer.alloc(16);
  const [leftText, rightText = ""] = address.split("::", 2);
  const left = leftText ? leftText.split(":") : [];
  const right = rightText ? rightText.split(":") : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  groups.slice(0, 8).forEach((group, index) => output.writeUInt16BE(Number.parseInt(group || "0", 16), index * 2));
  return output;
}
