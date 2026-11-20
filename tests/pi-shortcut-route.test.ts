import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildPiHttpRequest,
  parsePiHttpResponse,
  PI_HTTP_BODY_LIMIT,
  piShortcutPathAllowed,
} from "../src/hosted/pi-shortcut-http.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test("Pi shortcut allowlist accepts only shutdown and bounded delay paths", () => {
  for (const path of ["/shutdown", "/shutdown/now", "/delay", "/delay/increase", "/delay/foo-bar"]) {
    assert.equal(piShortcutPathAllowed(path), true, path);
  }
  for (const path of [
    "/",
    "/status",
    "/shutdown/now/again",
    "/delay/increase/again",
    "/delay/UP",
    "/delay/increase?token=secret",
  ]) assert.equal(piShortcutPathAllowed(path), false, path);
});

test("Pi HTTP request builder preserves query, selected headers, and binary body", () => {
  const body = new Uint8Array([0, 1, 2, 255]);
  const built = buildPiHttpRequest({
    method: "POST",
    pathAndQuery: "/delay/increase?minutes=5%20more&keep=%2F",
    authorization: "Bearer shortcut-test-token",
    contentType: "application/octet-stream",
    body,
  });
  const headerEnd = findHeaderEnd(built);
  assert.ok(headerEnd >= 0);
  assert.equal(
    decoder.decode(built.subarray(0, headerEnd)),
    [
      "POST /delay/increase?minutes=5%20more&keep=%2F HTTP/1.1",
      "Host: 127.0.0.1",
      "Connection: close",
      "Authorization: Bearer shortcut-test-token",
      "Content-Type: application/octet-stream",
      "Content-Length: 4",
    ].join("\r\n"),
  );
  assert.deepEqual(built.subarray(headerEnd + 4), body);
  assert.throws(() => buildPiHttpRequest({
    method: "POST",
    pathAndQuery: "/shutdown",
    body: new Uint8Array(PI_HTTP_BODY_LIMIT + 1),
  }));
});

test("Pi HTTP response parser handles Content-Length and close-delimited bodies", () => {
  const fixed = parsePiHttpResponse(encoder.encode(
    "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}ignored",
  ));
  assert.equal(fixed.status, 202);
  assert.equal(fixed.contentType, "application/json");
  assert.equal(decoder.decode(fixed.body), "{\"ok\":true}");

  const closeDelimited = parsePiHttpResponse(encoder.encode(
    "HTTP/1.0 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n\r\ndelay=30",
  ));
  assert.equal(closeDelimited.status, 200);
  assert.equal(closeDelimited.contentType, "text/plain; charset=utf-8");
  assert.equal(decoder.decode(closeDelimited.body), "delay=30");
});

test("Pi HTTP response parser rejects malformed, chunked, truncated, and oversized bodies", () => {
  assert.throws(() => parsePiHttpResponse(encoder.encode("not http\r\n\r\n")));
  assert.throws(() => parsePiHttpResponse(encoder.encode(
    "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
  )));
  assert.throws(() => parsePiHttpResponse(encoder.encode(
    "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort",
  )));
  const oversized = new Uint8Array(
    encoder.encode("HTTP/1.1 200 OK\r\n\r\n").byteLength + PI_HTTP_BODY_LIMIT + 1,
  );
  oversized.set(encoder.encode("HTTP/1.1 200 OK\r\n\r\n"));
  assert.throws(() => parsePiHttpResponse(oversized));
});

function findHeaderEnd(raw: Uint8Array): number {
  for (let index = 0; index <= raw.byteLength - 4; index += 1) {
    if (raw[index] === 13 && raw[index + 1] === 10 && raw[index + 2] === 13 && raw[index + 3] === 10) {
      return index;
    }
  }
  return -1;
}

test("the Pi shutdown token header is forwarded to the Pi", async () => {
  const { buildPiHttpRequest } = await import("../src/hosted/pi-shortcut-http.js");
  const text = new TextDecoder().decode(buildPiHttpRequest({ method: "POST", pathAndQuery: "/shutdown", shutdownToken: "abc" }));
  assert.match(text, /
X-Shutdown-Token: abc
/);
});
