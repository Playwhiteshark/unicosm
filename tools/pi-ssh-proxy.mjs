#!/usr/bin/env node

import { randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import WebSocket from "ws";

export const PI_SSH_FRAME_TYPE = Object.freeze({
  OPEN: 1,
  OPEN_OK: 2,
  OPEN_FAIL: 3,
  DATA: 4,
  CLOSE: 5,
});

const HEADER_BYTES = 5;
// Relay-owned /pi/* shortcuts use 0x80000000..0xffffffff.
// Pick a fresh low-range ID for every ProxyCommand process.
export function createProxyStreamId() {
  return randomInt(1, 0x8000_0000);
}

const STREAM_ID = createProxyStreamId();
const OPEN_TIMEOUT_MS = 15_000;

// This is a deliberately minimal copy of src/hosted/egress-protocol.ts so the
// OpenSSH ProxyCommand works before dist/ has been built. A deterministic test
// verifies both codecs produce and consume identical bytes.
export function encodeProxyFrame(type, streamId, payload = new Uint8Array()) {
  if (!Number.isInteger(type) || type < PI_SSH_FRAME_TYPE.OPEN || type > PI_SSH_FRAME_TYPE.CLOSE) {
    throw new Error(`Unknown tunnel frame type: ${String(type)}.`);
  }
  if (!Number.isInteger(streamId) || streamId < 0 || streamId > 0xffff_ffff) {
    throw new Error("Tunnel streamId must be a uint32.");
  }
  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : toUint8Array(payload);
  const frame = new Uint8Array(HEADER_BYTES + body.byteLength);
  frame[0] = type;
  new DataView(frame.buffer).setUint32(1, streamId, false);
  frame.set(body, HEADER_BYTES);
  return frame;
}

export function decodeProxyFrame(data) {
  const bytes = toUint8Array(data);
  if (bytes.byteLength < HEADER_BYTES) throw new Error("Tunnel frame is shorter than its header.");
  const type = bytes[0];
  if (!Number.isInteger(type) || type < PI_SSH_FRAME_TYPE.OPEN || type > PI_SSH_FRAME_TYPE.CLOSE) {
    throw new Error(`Unknown tunnel frame type: ${String(type)}.`);
  }
  return {
    type,
    streamId: new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES).getUint32(1, false),
    payload: bytes.slice(HEADER_BYTES),
  };
}

function toUint8Array(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError("Tunnel frame data must be binary.");
}

function parseEnvFile(filePath) {
  let source;
  try {
    source = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return new Map();
    throw error;
  }

  const values = new Map();
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) continue;
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

function readConfiguration() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let fileValues;
  const get = (name) => {
    const environmentValue = process.env[name]?.trim();
    if (environmentValue) return environmentValue;
    fileValues ??= parseEnvFile(path.join(repoRoot, ".env"));
    return fileValues.get(name)?.trim() ?? "";
  };

  const url = get("UCL_ADMIN_URL");
  const token = get("UCL_ADMIN_TOKEN");
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("UCL_ADMIN_URL must be set to the relay's wss://.../admin/client URL.");
  }
  if (parsed.protocol !== "wss:") {
    throw new Error("UCL_ADMIN_URL must use wss://.");
  }
  if (!token) throw new Error("UCL_ADMIN_TOKEN must be set.");
  return { url: parsed.toString(), token };
}

export function runProxyCommand() {
  let configuration;
  try {
    configuration = readConfiguration();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
    return;
  }

  let finished = false;
  let opened = false;
  let openTimer;
  const websocket = new WebSocket(configuration.url, {
    headers: { Authorization: `Bearer ${configuration.token}` },
    handshakeTimeout: OPEN_TIMEOUT_MS,
    maxPayload: 2 * 1024 * 1024,
  });

  const finish = (code, message) => {
    if (finished) return;
    finished = true;
    if (openTimer) clearTimeout(openTimer);
    process.stdin.pause();
    process.stdin.removeAllListeners("data");
    process.stdin.removeAllListeners("end");
    process.stdin.removeAllListeners("error");
    if (message) process.stderr.write(`${message}\n`);
    if (websocket.readyState === WebSocket.CONNECTING || websocket.readyState === WebSocket.OPEN) {
      websocket.terminate();
    }
    const exit = () => process.exit(code);
    if (process.stdout.writableNeedDrain) process.stdout.once("drain", exit);
    else setImmediate(exit);
  };

  openTimer = setTimeout(() => {
    finish(1, "Timed out after 15 seconds waiting for admin tunnel OPEN_OK.");
  }, OPEN_TIMEOUT_MS);

  websocket.once("open", () => {
    websocket.send(
      encodeProxyFrame(PI_SSH_FRAME_TYPE.OPEN, STREAM_ID, "127.0.0.1:22"),
      { binary: true },
      (error) => {
        if (error) finish(1, `Could not request the SSH tunnel: ${error.message}`);
      },
    );
  });

  websocket.on("message", (rawData, isBinary) => {
    if (!isBinary) {
      finish(1, "Admin tunnel returned a non-binary frame.");
      return;
    }

    let frame;
    try {
      const data = Array.isArray(rawData) ? Buffer.concat(rawData) : rawData;
      frame = decodeProxyFrame(data);
    } catch (error) {
      finish(1, `Admin tunnel returned an invalid frame: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (frame.streamId !== STREAM_ID) return;

    if (!opened) {
      if (frame.type === PI_SSH_FRAME_TYPE.OPEN_FAIL) {
        const reason = new TextDecoder().decode(frame.payload).slice(0, 200) || "request rejected";
        finish(1, `Admin tunnel could not open SSH: ${reason}`);
        return;
      }
      if (frame.type !== PI_SSH_FRAME_TYPE.OPEN_OK) {
        finish(1, "Admin tunnel returned data before OPEN_OK.");
        return;
      }
      opened = true;
      if (openTimer) clearTimeout(openTimer);

      process.stdin.on("data", (chunk) => {
        process.stdin.pause();
        websocket.send(
          encodeProxyFrame(PI_SSH_FRAME_TYPE.DATA, STREAM_ID, chunk),
          { binary: true },
          (error) => {
            if (error) finish(1, `Admin tunnel write failed: ${error.message}`);
            else if (!finished) process.stdin.resume();
          },
        );
      });
      process.stdin.once("end", () => {
        if (websocket.readyState !== WebSocket.OPEN) return;
        websocket.send(
          encodeProxyFrame(PI_SSH_FRAME_TYPE.CLOSE, STREAM_ID),
          { binary: true },
          (error) => {
            if (error) finish(1, `Admin tunnel close failed: ${error.message}`);
            else websocket.close(1000, "stdin closed");
          },
        );
      });
      process.stdin.once("error", (error) => finish(1, `SSH input failed: ${error.message}`));
      process.stdin.resume();
      return;
    }

    if (frame.type === PI_SSH_FRAME_TYPE.DATA) {
      if (!process.stdout.write(frame.payload)) {
        websocket.pause();
        process.stdout.once("drain", () => websocket.resume());
      }
      return;
    }
    if (frame.type === PI_SSH_FRAME_TYPE.CLOSE) finish(0);
  });

  websocket.once("error", (error) => finish(1, `Admin tunnel WebSocket failed: ${error.message}`));
  websocket.once("close", () => {
    finish(opened ? 0 : 1, opened ? undefined : "Admin tunnel closed before OPEN_OK.");
  });
  process.once("SIGINT", () => finish(1));
  process.once("SIGTERM", () => finish(1));
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) runProxyCommand();
