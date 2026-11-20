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
