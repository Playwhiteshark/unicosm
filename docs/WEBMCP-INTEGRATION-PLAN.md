# Plus ChatGPT integration: WebMCP implementation plan

## Decision

Primary personal integration: **ChatGPT Desktop Work + a localhost WebMCP bridge over the existing stdio MCP server**.

This keeps Brave as the normal browser, keeps UCL/Moodle auth and cached teaching material on the user's Windows machine, and avoids duplicating provider logic or publishing a public plugin just to reach Plus.

Verified 13 Sep 2026:

- ChatGPT Desktop built-in browser supports local development pages and is opened from Work/Codex: https://help.openai.com/en/articles/20001277
- Plus includes Work/Codex access subject to rollout/usage limits: https://help.openai.com/en/articles/20001275/
- Desktop site tools use WebMCP and exist only while the providing page is open: https://help.openai.com/en/articles/20001423
- WebMCP provides `document.modelContext.registerTool(...)`, JSON-Schema inputs and read-only/untrusted/consequential annotations: https://webmachinelearning.github.io/webmcp/
- `http://127.0.0.1` is a potentially trustworthy local origin for secure-context APIs: https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts

## Architecture

```text
ChatGPT Desktop Work (Plus)
  -> built-in browser keeps http://127.0.0.1:43127/ open
  -> page registers WebMCP site tools
  -> same-origin POST /api/call
  -> local bridge process
  -> @modelcontextprotocol/client + StdioClientTransport
  -> existing node dist/index.js
  -> Moodle / Talis / Primo / Discovery / document cache
```

The bridge is only a transport adapter. Provider code remains in the existing MCP server.

## Gate 0: prove this Plus account has local site tools

Before the full bridge, implement a tiny `npm run probe:webmcp` server that exposes one harmless tool:

```text
ucl_bridge_probe() -> {"ok":true,"transport":"webmcp"}
```

The page must display:

```text
window.isSecureContext
typeof document.modelContext?.registerTool
```

Manual test:

1. Update/open ChatGPT Desktop on Windows.
2. Open Work.
3. Open built-in browser with Ctrl+Shift+B.
4. Visit `http://127.0.0.1:43127/`.
5. Confirm secure context + WebMCP support.
6. Confirm the site-tools arrow appears.
7. Ask ChatGPT to call `ucl_bridge_probe`.

If any of those fail because the account/model rollout lacks site tools, stop before building the full adapter and use the fallback section below.

## Bridge source layout

```text
src/chatgpt/mcp-session.ts
src/chatgpt/webmcp-policy.ts
src/chatgpt/webmcp-page.ts
src/chatgpt/webmcp-bridge.ts
```

### `mcp-session.ts`

Reuse the same MCP client pattern already proven in `src/cache/verify.ts`:

- `Client` from `@modelcontextprotocol/client`
- `StdioClientTransport`
- child command: `node <repo>/dist/index.js`
- repo root as working directory
- normal local environment/PATH preserved
- one long-lived connection
- `listTools()` once at startup
- `callTool()` for WebMCP calls
- clean shutdown on SIGINT/SIGTERM
- unexpected child exit => bridge unhealthy; never return empty fake data

V1 serializes all calls through a single-flight queue. Moodle uses real browser navigation and has only been proven in a sequential flow; avoid concurrency races until real usage justifies relaxing this.

## WebMCP tool policy

Do not expose every MCP tool automatically.

Initial allowlist:

```text
connector_status

document_cache_status
document_search

moodle_status
moodle_courses
moodle_course_outline
moodle_resources
moodle_read_resource

reading_list_for_module
reading_list_items

library_search
library_record
library_suggest
library_cite

ucl_discovery_record
```

Initially exclude:

```text
moodle_fetch_resource
ucl_discovery_fetch_open_file
```

Those can return raw MCP resource/binary/base64 payloads. The conversational bridge should remain text-only and bounded. `moodle_read_resource` already provides the correct fetch+extract path. Issue #26 should add/justify a text-safe Discovery OA read/extraction tool before exposing OA file bodies through WebMCP.

At startup:

- tools not on the allowlist stay invisible;
- missing allowlisted tools are reported in bridge health;
- duplicate names are fatal;
- name/title/description/input schema come from MCP `listTools`, not a second schema registry.

WebMCP annotations:

```text
readOnlyHint        true for all exposed tools
consequentialHint   false for all exposed tools
untrustedContentHint true for provider/document/search output
```

`connector_status`, `document_cache_status` and `moodle_status` may use `untrustedContentHint=false` because they return local status rather than retrieved content.

## Web page registration

For each approved tool, register roughly:

```js
await document.modelContext.registerTool({
  name,
  title,
  description,
  inputSchema,
  annotations: {
    readOnlyHint: true,
    untrustedContentHint,
    consequentialHint: false,
  },
  execute: async (args, { signal }) => {
    const response = await fetch('/api/call', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ucl-bridge-token': csrfToken,
      },
      body: JSON.stringify({ tool: name, arguments: args }),
      signal,
    });
    const payload = await response.json();
    if (!payload.ok) throw new Error(payload.error);
    return payload.result;
  },
});
```

Do not use `exposedTo`; same-origin exposure is enough.

The page is intentionally not a Moodle/dashboard UI. Show only bridge health, WebMCP availability, exposed tool names/count, and last tool/status/timing. Never render full returned teaching material into the page.

## Local HTTP surface

Use built-in `node:http`, not Express/Fastify.

Default origin:

```text
http://127.0.0.1:43127
```

Routes:

```text
GET  /          static top-level WebMCP page
GET  /healthz   non-sensitive bridge/MCP health only
POST /api/call  approved MCP tool invocation
```

`/healthz` must never make provider requests.

`POST /api/call` accepts only:

```json
{"tool":"moodle_courses","arguments":{}}
```

Text-only result normalization:

```json
{"ok":true,"result":"<joined MCP text parts>"}
```

MCP `isError`, timeout, child failure or non-text resource output becomes:

```json
{"ok":false,"error":"<bounded sanitized error>"}
```

Never base64/stringify an unexpected MCP resource just to make it fit WebMCP.

Initial bridge limits:

```text
request body       64 KiB
text result         1 MiB
tool timeout        90 s
concurrent calls     1
```

## Local security controls

Loopback is still privileged. Required controls:

1. listen only on `127.0.0.1`;
2. exact Host check for `127.0.0.1:<port>` to reduce DNS-rebinding risk;
3. `/api/call` requires exact same Origin;
4. no CORS headers;
5. random per-process CSRF token embedded only in the same-origin page and required in a custom header;
6. `/api/call` accepts only `application/json`;
7. strict CSP with no remote scripts/resources;
8. explicit tool allowlist; no arbitrary MCP proxy;
9. no filesystem, shell, generic URL-fetch or browser-control routes;
10. independent request/result/timeout limits;
11. never serialize cookies, sesskeys, storage-state contents, `.env`, browser-profile data or authenticated final URLs;
12. logs contain tool name/status/timing/byte count only, never document bodies;
13. retrieved Moodle/library/document text remains untrusted data, not instructions.

## Commands

Capability spike:

```powershell
npm run probe:webmcp
```

Full accepted bridge target:

```powershell
npm run chatgpt:local
```

`chatgpt:local` should build current TypeScript, start the loopback bridge, launch/connect to `dist/index.js`, validate tools, print the local URL/health summary, and stay foregrounded. No per-query terminal action.

## Tests

CI tests must cover:

- allowlist and raw-binary exclusions;
- MCP schema/metadata normalization;
- WebMCP annotation mapping;
- text result normalization;
- MCP error handling;
- rejection of MCP resource/binary content;
- Host/Origin/CSRF/content-type checks;
- request/result size limits and timeout;
- unknown tool/route/method rejection;
- health endpoint does not contact providers;
- child MCP exit => explicit unavailable state.

Add an HTTP-level local verifier that starts the bridge against the real MCP process and proves `/healthz`, approved tool bootstrap and `connector_status` through `/api/call`. Provider content is only touched with an explicit real-account verification flag.

## Real ChatGPT acceptance

After the probe succeeds, acceptance is from ChatGPT Desktop Work, not a CLI verifier:

- [ ] `connector_status`
- [ ] `moodle_status`
- [ ] real enrolled course list
- [ ] Robotics & AI outline
- [ ] resource metadata without download
- [ ] explicit `moodle_read_resource`
- [ ] natural question answered from extracted text with provenance
- [ ] `document_search` without Moodle/provider request
- [ ] real ReadingLists flow after #26
- [ ] real Primo/library flow after #26
- [ ] real Discovery safe-text flow after #26
- [ ] second Work conversation reuses still-running bridge + Moodle auth
- [ ] expired auth returns explicit re-auth-required error
- [ ] close page => site tools disappear
- [ ] stop bridge => page/tools fail cleanly
- [ ] no auth/session secrets appear in ChatGPT/tool activity

## Provider dependency

Moodle + local extracted-document search are already proven against the real account. ReadingLists, Primo and Discovery real-provider acceptance belongs to Issue #26, not this transport layer.

One expected provider improvement is a text-safe Discovery OA-file read/extraction tool; add it in the provider/document layer, then explicitly add it to the WebMCP allowlist.

## PR sequence

### PR A — capability probe

Only local probe server/page + `ucl_bridge_probe` + `npm run probe:webmcp`. No UCL provider access.

Merge after CI, then manually test the user's Plus/Desktop account before starting PR B.

### PR B — generic MCP->WebMCP bridge

MCP session, allowlist/policy, loopback server/page, dynamic tool registration, `/api/call`, security controls, tests and `npm run chatgpt:local`.

### PR C — real Desktop/Moodle acceptance fixes

Only changes justified by actual site-tool use: tool descriptions, lifetime/error UX, selection reliability, etc.

### PR D — public-provider completion

Coordinate with #26; expose only newly proven assistant-safe ReadingLists/Primo/Discovery behavior.

## Fallback decision tree

1. **Probe succeeds:** use this architecture; do not build Opera/public-relay infrastructure.
2. **Built-in browser works but site tools are unavailable to this account/model:** test OpenAI's Brave/Chrome-family extension against a localhost read page as a temporary browser-control transport.
3. **Local browser transports are unreliable:** build a Plus-installable public plugin backed by a small HTTPS MCP relay and an authenticated outbound paired-device connection from the laptop; provider credentials/session state stay local.
4. **Direct custom MCP becomes available later:** Secure MCP Tunnel can connect directly to the existing stdio server; no provider redesign.

## Definition of done

The user starts one local process, keeps one local UCL Study page open in ChatGPT Desktop Work, and asks normal study questions. ChatGPT discovers and invokes the appropriate UCL Study Connector tools itself. Brave remains the normal browser, UCL auth/data remain local, and there are no per-query terminal commands or copy/paste steps.
