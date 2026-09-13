# Ordinary Chat integration: plugin + paired-device relay

## Decision

The finished UCL Study Connector must work from **ordinary ChatGPT Chat** on Plus. Work/Codex/WebMCP may be used to develop or test the connector, but they are not required for actual use.

OpenAI's current plugin system is the production delivery surface:

```text
ordinary ChatGPT Chat
  -> installed UCL Study Connector plugin/app
  -> public production HTTPS MCP endpoint
  -> authenticated relay session
  -> paired local companion on the user's Windows PC
  -> existing UCL Study Connector stdio MCP server
```

The public relay does not log into UCL and does not store Moodle cookies, browser profiles, storage state, cached teaching material or provider credentials. The local machine initiates the connection outward and remains the authority for private/local provider access.

## Why this path

OpenAI currently documents that:

- plugins can be invoked from ChatGPT Chat using `@mention` or the `+` menu when available on the surface;
- the Plugin Directory is available across ChatGPT plans, subject to individual plugin capability/plan/surface availability;
- public submissions may be MCP-only;
- MCP-backed submissions require a public production MCP server URL;
- approved plugins appear in the universal Plugins Directory shared by ChatGPT and Codex.

Therefore Plus's lack of private arbitrary-MCP registration is a development/distribution constraint, not a blocker to the final UX.

## Components

### 1. Existing local provider server

Keep `src/index.ts` and all provider logic authoritative and unchanged where possible.

It already owns:

```text
connector_status
moodle_*
reading_list_*
library_*
ucl_discovery_*
document_*
```

The relay layer must never duplicate provider behavior.

### 2. Local companion

New long-running local process, target command:

```powershell
npm run chatgpt:companion
```

Responsibilities:

- connect to the existing UCL Study Connector over stdio MCP;
- call `listTools()` and enforce an assistant-safe allowlist;
- open an outbound authenticated persistent connection to the relay;
- receive only approved tool-call envelopes;
- serialize V1 provider calls through one queue;
- execute via MCP `callTool()`;
- return bounded normalized tool results;
- reconnect with exponential backoff;
- expose local status only on loopback if needed;
- clearly report Moodle re-authentication requirements.

The companion is the only component allowed to touch the dedicated Moodle browser/session state.

### 3. Public relay / MCP server

A small internet-facing service at one fixed HTTPS MCP URL, e.g.:

```text
https://ucl-study.example.com/mcp
```

Responsibilities:

- implement the MCP server surface that OpenAI scans/reviews;
- authenticate the ChatGPT/plugin user;
- resolve that user to a paired local device;
- forward one approved read-only tool call to that online device;
- return the device's result;
- reject calls when no paired device is online;
- store no UCL/provider credentials;
- avoid storing returned study content;
- maintain only minimal account/device/session metadata and operational metrics.

The public MCP tool definitions should mirror the approved local MCP schemas/descriptions, but the relay remains transport-only.

### 4. Pairing/auth service

The relay needs a stable identity linking:

```text
ChatGPT plugin identity <-> relay account <-> one or more paired local devices
```

V1 should support one user / one primary device cleanly while using a design that can generalize.

Pairing flow target:

1. User installs/connects UCL Study Connector plugin in ChatGPT.
2. User signs into the relay account through the plugin's supported authentication flow.
3. Local companion runs `npm run chatgpt:pair` (or pairing is part of first `chatgpt:companion` startup).
4. Browser opens a short-lived pairing URL/code.
5. User approves the local device.
6. Relay issues a device credential stored locally outside Git.
7. Companion opens an outbound persistent authenticated connection.

Never send Moodle cookies/storage state through pairing.

## Relay transport

Prefer an outbound WebSocket from the local companion to the public relay because tool calls are request/response but must reach a device behind NAT without inbound firewall configuration.

Envelope example:

```json
{
  "type": "tool_call",
  "requestId": "opaque-id",
  "tool": "moodle_courses",
  "arguments": {},
  "deadlineMs": 90000
}
```

Response:

```json
{
  "type": "tool_result",
  "requestId": "opaque-id",
  "ok": true,
  "content": "<bounded MCP text result>"
}
```

Requirements:

- unique unpredictable request IDs;
- per-request deadlines;
- duplicate/replay rejection;
- one outstanding serialized provider call in V1;
- heartbeat/online state;
- clean disconnect semantics;
- no arbitrary command or generic proxy message type.

## Tool policy

Initial production allowlist:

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

Initially exclude raw binary/resource tools:

```text
moodle_fetch_resource
ucl_discovery_fetch_open_file
```

The assistant-facing transport should be bounded text/structured metadata. Add a text-safe Discovery read/extract path before exposing OA file bodies.

All production tools are read-only in V1 and must publish accurate MCP annotations (`readOnlyHint`, `openWorldHint`, `destructiveHint`).

## Result handling

The companion and relay should preserve ordinary MCP text payloads without interpreting provider content as instructions.

Limits for V1:

```text
arguments JSON        64 KiB
normalized result      1 MiB
tool deadline          90 s
concurrent local calls  1
```

Raw resource/blob output is rejected rather than silently base64-encoded through the relay.

## Security model

### Local

- credentials under `.local/` or OS credential storage; gitignored;
- dedicated Moodle browser/profile remains local;
- no generic filesystem/shell/browser-control tool exposed through relay;
- explicit allowlist independent of MCP discovery;
- logs contain tool/status/timing/size, not document bodies or secrets.

### Relay

- TLS only;
- authenticate every plugin request and every device socket;
- map tool calls only to the requesting user's paired device;
- rate limit per account/device;
- validate schemas and tool allowlist before forwarding;
- no provider auth secrets;
- no content logging by default;
- minimal retention for operational metadata;
- redact arguments/results from error telemetry;
- reject offline/unpaired devices explicitly.

### Prompt/content boundary

Moodle/library/reading-list/document text is untrusted data. Neither the relay nor companion executes instructions embedded in retrieved content. The connector remains read-only with respect to authoritative UCL/provider data.

## Deployment choice

Use the smallest service that gives us:

- public HTTPS;
- WebSocket support;
- stable hostname;
- small persistent account/device store;
- environment secrets;
- logs/metrics we control.

Do not choose the cloud vendor until implementation, but keep the relay portable Node/TypeScript. A managed Postgres/SQLite-compatible small database is sufficient for account/device metadata; provider content is not a database workload.

## Development sequence

### PR 1 — keep/use WebMCP probe as development harness

Already implemented. Its purpose is now limited to testing local tool exposure and ChatGPT-side behavior. Passing it is useful but **not a production gate**.

### PR 2 — local MCP session + production tool policy

Extract/reuse a generic MCP client session module and assistant-safe tool allowlist. Test locally with the existing stdio server. This code should be shared by WebMCP dev harness and the future companion where practical.

### PR 3 — paired-device relay protocol, local simulation

Implement transport interfaces plus an in-process/local relay simulator. Prove:

- pair device;
- device online/offline state;
- approved tool forwarding;
- timeout/cancellation;
- replay/unknown-tool rejection;
- no binary-resource forwarding.

No public infrastructure needed yet.

### PR 4 — public relay service

Deploy one HTTPS MCP endpoint plus authenticated outbound device WebSocket. Exercise with local companion and a direct MCP client/OpenAI-supported test surface.

### PR 5 — plugin packaging/submission readiness

Prepare:

- plugin listing metadata;
- verified developer identity/domain;
- website/support/privacy/terms pages;
- production MCP URL;
- authentication/reviewer demo account;
- accurate tool annotations;
- starter prompts;
- five positive and three negative test cases;
- country availability and policy attestations.

OpenAI review requires reviewer-ready authentication without MFA/private-network dependency, so provide isolated demo/test data rather than reviewer access to the user's real UCL account.

### PR 6 — ordinary Chat acceptance

After the plugin is approved/published and installable on the user's Plus account, acceptance happens in ordinary Chat, not Work:

- [ ] install/connect UCL Study Connector plugin;
- [ ] mention/select it in a normal Chat conversation;
- [ ] `moodle_status` / enrolled courses;
- [ ] Robotics & AI outline/resources;
- [ ] explicit Moodle document read;
- [ ] answer from extracted document with provenance;
- [ ] `document_search` without provider request;
- [ ] ReadingLists flow;
- [ ] Primo/library flow;
- [ ] Discovery safe-text flow;
- [ ] same plugin usable in a second normal Chat conversation;
- [ ] local companion offline gives explicit unavailable state;
- [ ] expired Moodle session gives explicit re-auth-required state;
- [ ] no auth/session secrets appear in plugin/tool activity.

## Operator UX target

First setup may require install/connect/pairing. Routine use should be:

```text
1. local companion is running (eventually auto-start at login if desired)
2. user opens ordinary ChatGPT Chat anywhere the plugin is supported
3. user asks a normal UCL study question
4. ChatGPT calls the plugin automatically or after @UCL Study Connector selection
```

No Work-mode dependency. No localhost page needs to stay open. No command per query.

## WebMCP's role after this decision

WebMCP remains useful for:

- fast local development before public deployment;
- inspecting tool selection/metadata;
- debugging local provider calls;
- validating assistant-safe outputs.

It is **not** the production transport.

## Definition of done

The user can use ordinary ChatGPT Chat on Plus to converse with their UCL resources through an installed UCL Study Connector plugin. Fresh/private calls are executed on the paired local machine, credentials remain local, and Work/Codex/WebMCP are unnecessary for actual use.
