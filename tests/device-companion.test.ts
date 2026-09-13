import assert from "node:assert/strict";
import test from "node:test";

import {
  loadDeviceCompanionConfig,
  processRelayFrame,
} from "../src/chatgpt/device-companion.js";

function env(url: string): NodeJS.ProcessEnv {
  return {
    UCL_RELAY_WS_URL: url,
    UCL_RELAY_ACCOUNT_ID: "account_a",
    UCL_RELAY_DEVICE_TOKEN: "test-device-token",
  };
}

function call(requestId = "request_000000001", tool = "connector_status") {
  return JSON.stringify({
    type: "tool_call",
    requestId,
    tool,
    arguments: {},
    deadlineMs: 5_000,
  });
}

test("companion config requires secure remote WebSocket but permits loopback development", () => {
  assert.equal(loadDeviceCompanionConfig(env("wss://relay.example.test/device")).relayUrl, "wss://relay.example.test/device");
  assert.equal(loadDeviceCompanionConfig(env("ws://127.0.0.1:8787/device")).relayUrl, "ws://127.0.0.1:8787/device");
  assert.throws(
    () => loadDeviceCompanionConfig(env("ws://relay.example.test/device")),
    /must use wss/i,
  );
});

test("processes an approved relay call and returns bounded result envelope", async () => {
  const observed: Array<{ name: string; argumentsValue: Record<string, unknown> }> = [];
  const result = await processRelayFrame(call(), {
    async callTool(name, argumentsValue) {
      observed.push({ name, argumentsValue });
      return "status-ok";
    },
  });

  assert.deepEqual(observed, [{ name: "connector_status", argumentsValue: {} }]);
  assert.deepEqual(result, {
    type: "tool_result",
    requestId: "request_000000001",
    ok: true,
    content: "status-ok",
  });
});

test("rejects blocked tools before the local executor is called", async () => {
  let called = false;
  const result = await processRelayFrame(call("request_000000002", "moodle_fetch_resource"), {
    async callTool() {
      called = true;
      return "unexpected";
    },
  });

  assert.equal(called, false);
  assert.ok(result && !result.ok);
  if (result && !result.ok) assert.match(result.error, /not approved/i);
});

test("returns local execution failures without stack traces or multiline output", async () => {
  const result = await processRelayFrame(call("request_000000003"), {
    async callTool() {
      throw new Error("authentication required\nprivate stack-like detail");
    },
  });

  assert.ok(result && !result.ok);
  if (result && !result.ok) {
    assert.equal(result.requestId, "request_000000003");
    assert.equal(result.error.includes("\n"), false);
    assert.match(result.error, /authentication required/);
  }
});

test("ignores malformed frames that have no safe request id", async () => {
  let called = false;
  const executor = {
    async callTool() {
      called = true;
      return "unexpected";
    },
  };

  assert.equal(await processRelayFrame("not-json", executor), null);
  assert.equal(await processRelayFrame(JSON.stringify({ type: "tool_call" }), executor), null);
  assert.equal(called, false);
});

test("accepts Buffer WebSocket frames", async () => {
  const result = await processRelayFrame(Buffer.from(call("request_000000004"), "utf8"), {
    async callTool() {
      return "buffer-ok";
    },
  });
  assert.ok(result?.ok);
  if (result?.ok) assert.equal(result.content, "buffer-ok");
});
