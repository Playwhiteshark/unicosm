import assert from "node:assert/strict";
import test from "node:test";

import { WebSocketServer } from "ws";

import {
  DeviceCompanion,
  gateUnavailableTools,
  loadDeviceCompanionConfig,
  processRelayFrame,
  type CompanionSession,
} from "../src/chatgpt/device-companion.js";
import {
  auditProductionTools,
  CORE_PRODUCTION_TOOL_NAMES,
  PRODUCTION_TOOL_NAMES,
  splitMissingTools,
} from "../src/chatgpt/production-tool-policy.js";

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

function fakeSession(offered: readonly string[]) {
  const state = { closed: false, calls: [] as string[] };
  const session: CompanionSession = {
    async connect() {},
    async auditTools() {
      return auditProductionTools(offered.map((name) => ({ name, inputSchema: { type: "object" } })));
    },
    async callTool(name) {
      state.calls.push(name);
      return `${name}-ok`;
    },
    async close() {
      state.closed = true;
    },
  };
  return { session, state };
}

test("core tools are connector_status, the document cache and the always-registered Moodle tools", () => {
  for (const name of CORE_PRODUCTION_TOOL_NAMES) assert.ok((PRODUCTION_TOOL_NAMES as readonly string[]).includes(name));
  const { core, optional } = splitMissingTools(PRODUCTION_TOOL_NAMES);
  assert.deepEqual(core, [...CORE_PRODUCTION_TOOL_NAMES]);
  assert.deepEqual(optional, [
    "moodle_recordings",
    "moodle_recording_transcript",
    "union_status",
    "union_account_section",
    "reading_list_for_module",
    "reading_list_items",
    "library_search",
    "library_record",
    "library_suggest",
    "library_cite",
    "ucl_discovery_record",
    "timetable_events",
    "timetable_next",
    "study_spaces",
  ]);
});

test("the timetable and study-space tools pass through the relay with their arguments", async () => {
  const cases: Array<{ tool: string; args: Record<string, unknown> }> = [
    { tool: "timetable_events", args: { from: "2030-01-07", days: 7, includeDeadlines: true } },
    { tool: "timetable_next", args: { count: 3 } },
    { tool: "study_spaces", args: { location: "Example Library", date: "2030-01-07", minCapacity: 4 } },
  ];
  for (const [index, { tool, args }] of cases.entries()) {
    const observed: Array<{ name: string; argumentsValue: Record<string, unknown> }> = [];
    const requestId = `request_00000003${index}`;
    const frame = JSON.stringify({ type: "tool_call", requestId, tool, arguments: args, deadlineMs: 5_000 });
    const result = await processRelayFrame(frame, {
      async callTool(name, argumentsValue) {
        observed.push({ name, argumentsValue });
        return `${name}-result`;
      },
    });
    assert.deepEqual(observed, [{ name: tool, argumentsValue: args }], tool);
    assert.deepEqual(result, { type: "tool_result", requestId, ok: true, content: `${tool}-result` }, tool);
  }
});

test("a switched-off study_spaces is refused while the timetable still passes", async () => {
  const calls: string[] = [];
  const executor = gateUnavailableTools(
    { async callTool(name) { calls.push(name); return "ok"; } },
    () => new Set(["study_spaces"]),
  );
  const refused = await processRelayFrame(call("request_000000050", "study_spaces"), executor);
  assert.deepEqual(refused, { type: "tool_result", requestId: "request_000000050", ok: false, error: "study_spaces is not switched on for this university/profile." });
  const allowed = await processRelayFrame(call("request_000000051", "timetable_next"), executor);
  assert.deepEqual(allowed, { type: "tool_result", requestId: "request_000000051", ok: true, content: "ok" });
  assert.deepEqual(calls, ["timetable_next"]);
});

test("a tool that is not on the allowlist is refused with its name and never executed", async () => {
  for (const [index, tool] of ["study_spaces_book", "timetable_edit", "moodle_submit_assignment", "union_account_overview"].entries()) {
    let called = false;
    const requestId = `request_00000004${index}`;
    const result = await processRelayFrame(call(requestId, tool), {
      async callTool() {
        called = true;
        return "unexpected";
      },
    });
    assert.equal(called, false, tool);
    assert.deepEqual(result, { type: "tool_result", requestId, ok: false, error: `Tool is not approved for assistant transport: ${tool}` });
  }
});

test("calls for tools that are switched off get a clear error and never reach the connector", async () => {
  const calls: string[] = [];
  const executor = gateUnavailableTools(
    { async callTool(name) { calls.push(name); return "ok"; } },
    () => new Set(["union_status"]),
  );
  const refused = await processRelayFrame(call("request_000000010", "union_status"), executor);
  assert.ok(refused && !refused.ok);
  if (refused && !refused.ok) assert.equal(refused.error, "union_status is not switched on for this university/profile.");
  const allowed = await processRelayFrame(call("request_000000011", "moodle_courses"), executor);
  assert.ok(allowed?.ok);
  assert.deepEqual(calls, ["moodle_courses"]);
  const blocked = await processRelayFrame(call("request_000000012", "moodle_fetch_resource"), executor);
  assert.ok(blocked && !blocked.ok);
  if (blocked && !blocked.ok) assert.match(blocked.error, /not approved/i);
  assert.deepEqual(calls, ["moodle_courses"], "tools outside the allowlist are still never forwarded");
});

test("the helper refuses to start only when a core tool is missing", async () => {
  const { session, state } = fakeSession(CORE_PRODUCTION_TOOL_NAMES.filter((name) => name !== "moodle_courses"));
  const companion = new DeviceCompanion(loadDeviceCompanionConfig(env("ws://127.0.0.1:9/device")), session);
  await assert.rejects(companion.start(), /missing required tools: moodle_courses$/);
  assert.equal(state.closed, true);
});

test("the helper starts with only the core tools and refuses calls for the switched-off modules", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const connected = new Promise<void>((resolve) => server.once("connection", () => resolve()));
  const port = (server.address() as { port: number }).port;
  const { session, state } = fakeSession(CORE_PRODUCTION_TOOL_NAMES);
  const companion = new DeviceCompanion(loadDeviceCompanionConfig(env(`ws://127.0.0.1:${port}/device`)), session);
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.join(" ")); };
  try {
    await companion.start();
    await connected;
    assert.ok(logged.some((line) => line.includes("not switched on") && line.includes("union_status") && line.includes("library_cite")));
    const executor = companion["executor"];
    const refused = await processRelayFrame(call("request_000000020", "library_search"), executor);
    assert.ok(refused && !refused.ok);
    if (refused && !refused.ok) assert.equal(refused.error, "library_search is not switched on for this university/profile.");
    const allowed = await processRelayFrame(call("request_000000021", "moodle_status"), executor);
    assert.ok(allowed?.ok);
    assert.deepEqual(state.calls, ["moodle_status"]);
  } finally {
    await companion.stop();
    console.error = originalError;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.equal(state.closed, true);
});

test("the helper skips a call that waited past the relay's deadline, and gives the next one only the time left", async () => {
  const { ProductionMcpSession } = await import("../src/chatgpt/production-mcp-session.js");
  const session = new ProductionMcpSession();
  const timeouts: number[] = [];
  const ran: string[] = [];
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  // A stand-in for the connected MCP client.
  (session as unknown as { client: unknown }).client = {
    async callTool(request: { name: string }, options: { timeout: number }) {
      ran.push(request.name);
      timeouts.push(options.timeout);
      if (request.name === "moodle_courses") await slow;
      return { content: [{ type: "text", text: `${request.name} done` }] };
    },
  };
  const first = session.callTool("moodle_courses", {}, { deadlineAt: Date.now() + 60_000 });
  const stale = session.callTool("moodle_status", {}, { deadlineAt: Date.now() + 5 });
  const fresh = session.callTool("connector_status", {}, { deadlineAt: Date.now() + 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  assert.equal(await first, "moodle_courses done");
  await assert.rejects(stale, /deadline exceeded while the call was waiting its turn/);
  assert.equal(await fresh, "connector_status done");
  assert.deepEqual(ran, ["moodle_courses", "connector_status"], "the stale call never reached the connector");
  assert.ok(timeouts[0]! <= 60_000 && timeouts[0]! > 59_000);
  assert.ok(timeouts[1]! <= 30_000 && timeouts[1]! > 29_000, "the time left, not the full 85 seconds");
  assert.equal(await session.callTool("moodle_status", {}), "moodle_status done", "no deadline: the usual timeout");
  assert.equal(timeouts[2], 85_000);
});
