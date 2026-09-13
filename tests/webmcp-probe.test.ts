import assert from "node:assert/strict";
import test from "node:test";

import {
  isAllowedProbeHost,
  parseProbePort,
  probeSecurityHeaders,
  WEBMCP_PROBE_DEFAULT_PORT,
} from "../src/chatgpt/webmcp-probe.js";
import { renderWebMcpProbePage, WEBMCP_PROBE_TOOL } from "../src/chatgpt/webmcp-probe-page.js";

test("uses a deterministic safe default port and validates overrides", () => {
  assert.equal(parseProbePort(undefined), WEBMCP_PROBE_DEFAULT_PORT);
  assert.equal(parseProbePort("43128"), 43_128);
  assert.throws(() => parseProbePort("0"), /between 1024 and 65535/);
  assert.throws(() => parseProbePort("99999"), /between 1024 and 65535/);
  assert.throws(() => parseProbePort("abc"), /between 1024 and 65535/);
});

test("accepts only the exact loopback Host header", () => {
  assert.equal(isAllowedProbeHost("127.0.0.1:43127", 43_127), true);
  assert.equal(isAllowedProbeHost("localhost:43127", 43_127), false);
  assert.equal(isAllowedProbeHost("evil.example:43127", 43_127), false);
  assert.equal(isAllowedProbeHost(undefined, 43_127), false);
});

test("serves isolation headers needed by the local WebMCP page", () => {
  const headers = probeSecurityHeaders("test-nonce");
  assert.equal(headers["Cache-Control"], "no-store");
  assert.equal(headers["Origin-Agent-Cluster"], "?1");
  assert.equal(headers["Permissions-Policy"], "tools=(self)");
  assert.match(headers["Content-Security-Policy"] ?? "", /default-src 'none'/);
  assert.match(headers["Content-Security-Policy"] ?? "", /script-src 'nonce-test-nonce'/);
  assert.match(headers["Content-Security-Policy"] ?? "", /connect-src 'none'/);
});

test("probe page registers one harmless read-only WebMCP tool", () => {
  const html = renderWebMcpProbePage("test-nonce");
  assert.match(html, /<script type="module" nonce="test-nonce">/);
  assert.match(html, /document\.modelContext/);
  assert.match(html, /registerTool/);
  assert.match(html, new RegExp(WEBMCP_PROBE_TOOL));
  assert.match(html, /readOnlyHint:true/);
  assert.match(html, /untrustedContentHint:false/);
  assert.match(html, /consequentialHint:false/);
  assert.match(html, /does not access Moodle or UCL data/i);
});
