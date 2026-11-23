import assert from "node:assert/strict";
import net, { type Server, type Socket } from "node:net";
import { test } from "node:test";

import { WebSocket, WebSocketServer } from "ws";

import {
  decodeEgressFrame,
  EGRESS_FRAME_TYPE,
  egressHostAllowed,
  encodeEgressFrame,
} from "../src/hosted/egress-protocol.js";
import { EgressSocksServer } from "../src/hosted/egress-socks.js";
import {
  CLIENT_STREAM_ID_MAX,
  clientFrameDisposition,
  clientOwnsStream,
  closeOwnedClientStreams,
  forgetClientStreamEverywhere,
  rememberClientStream,
} from "../relay-worker/src/egress-client-streams.js";

class FakeRelaySocket {
  readonly sent: Uint8Array[] = [];
  readonly closedCodes: number[] = [];
  private attachment: unknown;

  constructor(attachment: unknown = { role: "client", clientStreamIds: [] }) {
    this.attachment = attachment;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  send(message: string | ArrayBuffer | ArrayBufferView): void {
    assert.notEqual(typeof message, "string");
    if (typeof message !== "string") {
      const bytes = message instanceof ArrayBuffer
        ? new Uint8Array(message)
        : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
      this.sent.push(bytes.slice());
    }
  }

  close(code: number): void {
    this.closedCodes.push(code);
  }
}

test("egress frames round-trip binary payloads and uint32 stream IDs", () => {
  for (const type of Object.values(EGRESS_FRAME_TYPE)) {
    const encoded = encodeEgressFrame(type, 0xfedc_ba98, new Uint8Array([0, 1, 127, 255]));
    assert.deepEqual(decodeEgressFrame(encoded), {
      type,
      streamId: 0xfedc_ba98,
      payload: new Uint8Array([0, 1, 127, 255]),
    });
  }
  assert.throws(() => decodeEgressFrame(new Uint8Array([1, 2, 3, 4])));
  assert.throws(() => encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN, -1));
});

test("relay closes every stream owned by a disconnected client", () => {
  const client = new FakeRelaySocket();
  const agent = new FakeRelaySocket({ role: "agent" });
  assert.equal(rememberClientStream(client, 11), true);
  assert.equal(rememberClientStream(client, 12), true);

  assert.deepEqual(closeOwnedClientStreams(client, [client], [agent]), [11, 12]);
  assert.deepEqual(agent.sent.map((message) => decodeEgressFrame(message)), [
    { type: EGRESS_FRAME_TYPE.CLOSE, streamId: 11, payload: new Uint8Array() },
    { type: EGRESS_FRAME_TYPE.CLOSE, streamId: 12, payload: new Uint8Array() },
  ]);
  assert.equal(clientOwnsStream(client, 11), false);
  assert.deepEqual(closeOwnedClientStreams(client, [client], [agent]), []);
});

test("relay replacement cleanup cannot close a replacement client's reused ID", () => {
  const replaced = new FakeRelaySocket();
  const replacement = new FakeRelaySocket();
  const agent = new FakeRelaySocket({ role: "agent" });
  assert.equal(rememberClientStream(replaced, 23), true);
  assert.equal(rememberClientStream(replacement, 23), true);

  assert.deepEqual(
    closeOwnedClientStreams(replaced, [replaced, replacement], [agent]),
    [],
  );
  assert.equal(agent.sent.length, 0);
  assert.equal(clientOwnsStream(replacement, 23), true);
});

test("relay cancels an interrupted pending OPEN on client disconnect", () => {
  const client = new FakeRelaySocket();
  const agent = new FakeRelaySocket({ role: "agent" });
  assert.equal(rememberClientStream(client, 31), true);

  closeOwnedClientStreams(client, [client], [agent]);

  assert.deepEqual(decodeEgressFrame(agent.sent[0]!), {
    type: EGRESS_FRAME_TYPE.CLOSE,
    streamId: 31,
    payload: new Uint8Array(),
  });
});

test("relay drops late client DATA and CLOSE after the agent closed the stream", () => {
  const client = new FakeRelaySocket();
  const agent = new FakeRelaySocket({ role: "agent" });
  assert.equal(rememberClientStream(client, 37), true);
  forgetClientStreamEverywhere([client], 37);

  for (const type of [EGRESS_FRAME_TYPE.DATA, EGRESS_FRAME_TYPE.CLOSE] as const) {
    const wire = encodeEgressFrame(type, 37, type === EGRESS_FRAME_TYPE.DATA ? "late" : undefined);
    const frame = decodeEgressFrame(wire);
    const disposition = clientFrameDisposition(client, frame);
    assert.equal(disposition, "drop");
    if (disposition === "close") client.close(1008);
    if (disposition === "forward") agent.send(wire);
  }

  assert.deepEqual(client.closedCodes, []);
  assert.deepEqual(agent.sent, []);
});

test("client cleanup leaves a concurrent relay-owned Pi stream untouched", () => {
  const client = new FakeRelaySocket();
  const agent = new FakeRelaySocket({ role: "agent" });
  const piStreamId = CLIENT_STREAM_ID_MAX + 1;
  const piOpen = encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN, piStreamId, "127.0.0.1:8765");
  agent.send(piOpen);
  assert.equal(rememberClientStream(client, 41), true);
  assert.equal(rememberClientStream(client, piStreamId), false);
  assert.equal(clientFrameDisposition(client, decodeEgressFrame(piOpen)), "close");

  closeOwnedClientStreams(client, [client], [agent]);

  const frames = agent.sent.map((message) => decodeEgressFrame(message));
  assert.equal(frames[0]?.streamId, piStreamId);
  assert.deepEqual(frames.slice(1), [{
    type: EGRESS_FRAME_TYPE.CLOSE,
    streamId: 41,
    payload: new Uint8Array(),
  }]);
});

test("home egress allowlist uses port 443 and DNS label boundaries", () => {
  for (const host of [
    "ucl.ac.uk",
    "moodle.ucl.ac.uk",
    "ucl.cloud.panopto.eu",
    "studentsunionucl.org",
    "www.studentsunionucl.org",
    "login.microsoftonline.com",
    "login.microsoft.com",
    "login.live.com",
    "aadcdn.msauth.net",
    "aadcdn.msftauth.net",
    "aadcdn.msauthimages.net",
    "example.microsoftazuread-sso.com",
    "challenges.cloudflare.com",
    "ucl-eu-west-2-moodle-sitedata.s3.eu-west-2.amazonaws.com",
  ]) assert.equal(egressHostAllowed(host, 443), true, host);

  for (const host of [
    "evil-ucl.ac.uk.example.com",
    "xucl.ac.uk",
    "ucl.ac.uk.example.com",
    "s3.eu-west-2.amazonaws.com",
    "example.com",
    "127.0.0.1",
  ]) assert.equal(egressHostAllowed(host, 443), false, host);
  assert.equal(egressHostAllowed("moodle.ucl.ac.uk", 80), false);
});

test("SOCKS CONNECT carries allowlisted traffic through the WebSocket tunnel", async (t) => {
  const echoServer = net.createServer((socket) => socket.pipe(socket));
  await listen(echoServer);
  const echoAddress = tcpAddress(echoServer);

  const relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => relay.once("listening", resolve));
  const relayAddress = relay.address();
  assert.ok(relayAddress && typeof relayAddress !== "string");

  let peerReadyResolve!: () => void;
  const peerReady = new Promise<void>((resolve) => { peerReadyResolve = resolve; });
  relay.on("connection", (ws) => {
    const streams = new Map<number, Socket>();
    peerReadyResolve();
    ws.on("message", (data, isBinary) => {
      if (!isBinary) return;
      const frame = decodeEgressFrame(data as Buffer);
      if (frame.type === EGRESS_FRAME_TYPE.OPEN) {
        const upstream = net.createConnection(echoAddress);
        streams.set(frame.streamId, upstream);
        upstream.once("connect", () => ws.send(encodeEgressFrame(EGRESS_FRAME_TYPE.OPEN_OK, frame.streamId)));
        upstream.on("data", (chunk) => ws.send(encodeEgressFrame(EGRESS_FRAME_TYPE.DATA, frame.streamId, chunk)));
        upstream.once("close", () => {
          streams.delete(frame.streamId);
          if (ws.readyState === WebSocket.OPEN) ws.send(encodeEgressFrame(EGRESS_FRAME_TYPE.CLOSE, frame.streamId));
        });
        return;
      }
      const upstream = streams.get(frame.streamId);
      if (frame.type === EGRESS_FRAME_TYPE.DATA) upstream?.write(frame.payload);
      if (frame.type === EGRESS_FRAME_TYPE.CLOSE) upstream?.destroy();
    });
    ws.once("close", () => {
      for (const stream of streams.values()) stream.destroy();
    });
  });

  const socks = new EgressSocksServer({
    tunnelUrl: `ws://127.0.0.1:${relayAddress.port}`,
    runtimeToken: "test-runtime-token",
    port: 0,
    openTimeoutMs: 2_000,
  });
  await socks.start();
  await peerReady;
  const socksAddress = socks.address;
  assert.ok(socksAddress);

  t.after(async () => {
    await socks.close();
    await closeWebSocketServer(relay);
    await closeServer(echoServer);
  });

  const client = net.createConnection({ host: "127.0.0.1", port: socksAddress.port });
  await new Promise<void>((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });
  t.after(() => client.destroy());
  client.pause();

  client.write(Buffer.from([5, 1, 0]));
  assert.deepEqual(await readExact(client, 2), Buffer.from([5, 0]));

  const host = Buffer.from("moodle.ucl.ac.uk", "utf8");
  client.write(Buffer.concat([
    Buffer.from([5, 1, 0, 3, host.length]),
    host,
    Buffer.from([1, 187]),
  ]));
  const response = await readExact(client, 10);
  assert.equal(response[0], 5);
  assert.equal(response[1], 0);

  const payload = Buffer.from("deterministic tunnel echo");
  client.write(payload);
  assert.deepEqual(await readExact(client, payload.length), payload);
  client.end();
});

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
}

function tcpAddress(server: Server): { host: string; port: number } {
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { host: "127.0.0.1", port: address.port };
}

async function readExact(socket: Socket, length: number): Promise<Buffer> {
  while (socket.readableLength < length) {
    await new Promise<void>((resolve, reject) => {
      const readable = () => { cleanup(); resolve(); };
      const failed = (error?: Error) => { cleanup(); reject(error ?? new Error("Socket closed.")); };
      const cleanup = () => {
        socket.off("readable", readable);
        socket.off("error", failed);
        socket.off("close", failed);
      };
      socket.once("readable", readable);
      socket.once("error", failed);
      socket.once("close", failed);
    });
  }
  return socket.read(length) as Buffer;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  for (const client of server.clients) client.terminate();
  return new Promise((resolve) => server.close(() => resolve()));
}

test("only Cloudflare-fronted and sign-in hosts are routed via the home agent", async () => {
  const { egressRouteViaHome } = await import("../src/hosted/egress-protocol.js");
  assert.equal(egressRouteViaHome("moodle.ucl.ac.uk", 443), true);
  assert.equal(egressRouteViaHome("login.microsoftonline.com", 443), true);
  assert.equal(egressRouteViaHome("static-assets-cdn.i.cloud.panopto.eu", 443), false);
  assert.equal(egressRouteViaHome("ucl-eu-west-2-moodle-sitedata.s3.eu-west-2.amazonaws.com", 443), false);
  assert.equal(egressRouteViaHome("moodle.ucl.ac.uk", 80), false);
});

test("SOCKS client stream allocation wraps within the low ID range", () => {
  const socks = new EgressSocksServer({
    tunnelUrl: "ws://127.0.0.1:1",
    runtimeToken: "unused",
  });
  const allocator = socks as unknown as {
    nextStreamId: number;
    allocateStreamId(): number;
  };
  allocator.nextStreamId = CLIENT_STREAM_ID_MAX;

  assert.equal(allocator.allocateStreamId(), CLIENT_STREAM_ID_MAX);
  assert.equal(allocator.allocateStreamId(), 1);
});
