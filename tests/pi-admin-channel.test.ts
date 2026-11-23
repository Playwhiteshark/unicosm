import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  decodeEgressFrame,
  EGRESS_FRAME_TYPE,
  encodeEgressFrame,
} from "../src/hosted/egress-protocol.js";
import {
  createProxyStreamId,
  decodeProxyFrame,
  encodeProxyFrame,
  PI_SSH_FRAME_TYPE,
} from "../tools/pi-ssh-proxy.mjs";

test("Pi SSH proxy uses only the client-owned low stream ID range", () => {
  for (let index = 0; index < 100; index += 1) {
    const streamId = createProxyStreamId();
    assert.ok(streamId >= 1);
    assert.ok(streamId <= 0x7fff_ffff);
  }
});

test("Pi SSH proxy frame codec matches the hosted egress protocol", () => {
  assert.deepEqual(PI_SSH_FRAME_TYPE, EGRESS_FRAME_TYPE);
  const payload = new Uint8Array([0, 1, 127, 128, 255]);
  for (const type of Object.values(EGRESS_FRAME_TYPE)) {
    const canonical = encodeEgressFrame(type, 0xfedc_ba98, payload);
    const proxy = encodeProxyFrame(type, 0xfedc_ba98, payload);
    assert.deepEqual(proxy, canonical);
    assert.deepEqual(decodeProxyFrame(canonical), decodeEgressFrame(proxy));
  }
});

test("Pi admin mode permits only the exact loopback SSH and Shortcut targets", () => {
  const agentPath = fileURLToPath(new URL("../deploy/pi-egress/egress_agent.py", import.meta.url));
  const python = String.raw`
import importlib.util
import sys
import types

client = types.ModuleType("websockets.asyncio.client")
client.ClientConnection = object
client.connect = None
sys.modules["websockets"] = types.ModuleType("websockets")
sys.modules["websockets.asyncio"] = types.ModuleType("websockets.asyncio")
sys.modules["websockets.asyncio.client"] = client

spec = importlib.util.spec_from_file_location("ucl_egress_agent", sys.argv[1])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)

assert module.parse_target(b"127.0.0.1:22", "admin") == ("127.0.0.1", 22)
assert module.parse_target(b"127.0.0.1:8765", "admin") == ("127.0.0.1", 8765)
for target in (
    b"localhost:22",
    b"127.0.0.1:2222",
    b"127.0.0.1:022",
    b"localhost:8765",
    b"127.0.0.1:8764",
    b"127.0.0.1:08765",
    b"127.0.0.1.:22",
    b" 127.0.0.1:22",
    b"moodle.ucl.ac.uk:443",
):
    try:
        module.parse_target(target, "admin")
    except ValueError:
        pass
    else:
        raise AssertionError(f"admin target unexpectedly allowed: {target!r}")

assert module.parse_target(b"moodle.ucl.ac.uk:443") == ("moodle.ucl.ac.uk", 443)
`;

  const candidates: Array<[string, string[]]> = process.platform === "win32"
    ? [["python", []], ["py", ["-3"]], ["python3", []]]
    : [["python3", []], ["python", []]];
  let result: ReturnType<typeof spawnSync> | undefined;
  for (const [command, prefix] of candidates) {
    result = spawnSync(command, [...prefix, "-c", python, agentPath], { encoding: "utf8" });
    if (!result.error || (result.error as NodeJS.ErrnoException).code !== "ENOENT") break;
  }
  assert.ok(result, "No Python interpreter was attempted.");
  assert.ifError(result.error);
  assert.equal(result.status, 0, String(result.stderr || result.stdout));
});
