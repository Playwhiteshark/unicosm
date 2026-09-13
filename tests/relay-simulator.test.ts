import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryRelaySimulator } from "../src/chatgpt/relay-simulator.js";

function toolCall(
  requestId: string,
  tool = "connector_status",
  deadlineMs = 1_000,
  argumentsValue: Record<string, unknown> = {},
) {
  return {
    type: "tool_call",
    requestId,
    tool,
    arguments: argumentsValue,
    deadlineMs,
  };
}

test("pairs one device and forwards an approved tool call", async () => {
  const relay = new InMemoryRelaySimulator();
  relay.pairDevice("account_a", "device_a", async (call) => `called:${call.tool}`);

  assert.deepEqual(relay.status("account_a"), {
    paired: true,
    deviceId: "device_a",
    online: true,
  });

  const result = await relay.forward("account_a", toolCall("request_000000001"));
  assert.deepEqual(result, {
    type: "tool_result",
    requestId: "request_000000001",
    ok: true,
    content: "called:connector_status",
  });
});

test("returns explicit unavailable states for unpaired and offline devices", async () => {
  const relay = new InMemoryRelaySimulator();
  const unpaired = await relay.forward("account_a", toolCall("request_000000002"));
  assert.equal(unpaired.ok, false);
  if (!unpaired.ok) assert.match(unpaired.error, /no paired device/i);

  relay.pairDevice("account_b", "device_b", async () => "ok");
  relay.disconnectDevice("account_b", "device_b");
  const offline = await relay.forward("account_b", toolCall("request_000000003"));
  assert.equal(offline.ok, false);
  if (!offline.ok) assert.match(offline.error, /offline/i);
});

test("reconnects only the already paired device identity", async () => {
  const relay = new InMemoryRelaySimulator();
  relay.pairDevice("account_a", "device_a", async () => "first");
  relay.disconnectDevice("account_a", "device_a");
  assert.throws(
    () => relay.connectDevice("account_a", "other_device", async () => "wrong"),
    /identity does not match/i,
  );

  relay.connectDevice("account_a", "device_a", async () => "second");
  const result = await relay.forward("account_a", toolCall("request_000000004"));
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.content, "second");
});

test("rejects unknown tools before forwarding", async () => {
  const relay = new InMemoryRelaySimulator();
  let called = false;
  relay.pairDevice("account_a", "device_a", async () => {
    called = true;
    return "unexpected";
  });

  await assert.rejects(
    relay.forward("account_a", toolCall("request_000000005", "moodle_fetch_resource")),
    /not approved/i,
  );
  assert.equal(called, false);
});

test("rejects duplicate request ids for the same account", async () => {
  const relay = new InMemoryRelaySimulator();
  relay.pairDevice("account_a", "device_a", async () => "ok");

  await relay.forward("account_a", toolCall("request_000000006"));
  await assert.rejects(
    relay.forward("account_a", toolCall("request_000000006")),
    /duplicate relay requestid/i,
  );
});

test("enforces the relay deadline", async () => {
  const relay = new InMemoryRelaySimulator();
  relay.pairDevice("account_a", "device_a", async () => await new Promise<string>(() => {}));

  const result = await relay.forward("account_a", toolCall("request_000000007", "connector_status", 10));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /deadline exceeded/i);
});

test("serializes calls to one paired device", async () => {
  const relay = new InMemoryRelaySimulator();
  let active = 0;
  let maximumActive = 0;
  const releases: Array<() => void> = [];

  relay.pairDevice("account_a", "device_a", async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise<void>((resolve) => releases.push(resolve));
    active -= 1;
    return "ok";
  });

  const first = relay.forward("account_a", toolCall("request_000000008"));
  const second = relay.forward("account_a", toolCall("request_000000009"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(maximumActive, 1);

  releases.shift()?.();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(maximumActive, 1);
  releases.shift()?.();

  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.ok, true);
  assert.equal(secondResult.ok, true);
  assert.equal(maximumActive, 1);
});
