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

The public relay does not log into UCL or Students' Union UCL and does not store provider cookies, browser profiles, storage state, cached teaching material or provider credentials. The local machine initiates the connection outward and remains the authority for private/local provider access.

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

It owns:

```text
connector_status
moodle_*
union_*
reading_list_*
library_*
ucl_discovery_*
document_*
```

The relay layer must never duplicate provider behavior.

### 2. Local companion

Long-running local process:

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
- clearly report provider re-authentication requirements.

The companion is the only component allowed to reach local Moodle and Students' Union browser-session state.

### 3. Public relay / MCP server

The internet-facing MCP endpoint is:

```text
https://your-relay.your-account.workers.dev/mcp
```

Responsibilities:

- implement the MCP server surface that OpenAI scans/reviews;
- authenticate the ChatGPT/plugin user;
- resolve that user to a paired local device;
- forward one approved provider-safe tool call to that online device;
- return the device's result;
- reject calls when no paired device is online;
- store no provider auth secrets;
- avoid storing returned study/account content;
- maintain only minimal account/device/session metadata and operational metrics.

The public MCP tool definitions mirror the approved local MCP schemas/descriptions, but the relay remains transport-only.

### 4. Pairing/auth service

The relay links:

```text
ChatGPT plugin identity <-> relay account <-> paired local device
```

The real-user OAuth grant maps to `local_account`; reviewer OAuth maps to an isolated synthetic `reviewer_demo` identity. Moodle and Students' Union cookies/session state never transit the pairing flow.

## Relay transport

The local companion uses an outbound WebSocket to the public relay so a tool call can reach a device behind NAT without inbound firewall configuration.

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

Current planned production allowlist:

```text
connector_status

document_cache_status
document_search

moodle_status
moodle_courses
moodle_course_outline
moodle_resources
moodle_read_resource

union_status
union_account_section

reading_list_for_module
reading_list_items

library_search
library_record
library_suggest
library_cite

ucl_discovery_record
```

The Union section tool accepts only:

```text
memberships
bookings
tickets
orders
courses
submissions
elections
saved
```

Explicitly excluded from assistant transport:

```text
moodle_fetch_resource
ucl_discovery_fetch_open_file
union_account_overview
```

`union_account_overview` remains local-only because it is broader than necessary. Profile editing, bank details, contact preferences, self-definition and other account-management sections are not exposed by `union_account_section` at all.

The assistant-facing transport stays bounded to text/structured metadata. Raw resource/blob output is rejected rather than silently base64-encoded through the relay.

All production tools are read-only with respect to authoritative provider data and publish accurate MCP annotations (`readOnlyHint`, `openWorldHint`, `destructiveHint`, `idempotentHint`). `moodle_read_resource` is the sole tool with `readOnlyHint: false` and `idempotentHint: false` because a successful read may update the disposable local extracted-text cache.

## Result handling

The companion and relay preserve ordinary MCP text payloads without interpreting provider content as instructions.

Limits:

```text
arguments JSON         64 KiB
normalized result       1 MiB
tool deadline           90 s
concurrent local calls   1
```

## Security model

### Local

- credentials and browser-session state under `.local/` or OS credential storage; gitignored;
- dedicated Moodle and Students' Union browser profiles/saved states remain local and separate;
- no generic filesystem/shell/browser-control tool exposed through relay;
- explicit allowlist independent of MCP discovery;
- Students' Union production access is restricted to eight read-only account sections;
- logs contain tool/status/timing/size, not document bodies, Union account bodies or secrets.

### Relay

- TLS only;
- authenticate every plugin request and every device socket;
- map tool calls only to the requesting user's paired device;
- validate schemas and tool allowlist before forwarding;
- no provider auth secrets;
- no content logging by default;
- minimal retention for operational metadata;
- redact arguments/results from error telemetry;
- reject offline/unpaired devices explicitly.

### Prompt/content boundary

Moodle, Students' Union, library, reading-list and document text is untrusted data. Neither the relay nor companion executes instructions embedded in retrieved content. The connector remains read-only with respect to authoritative provider data.

## Development sequence

Transport, OAuth pairing, reviewer isolation and the original 15-tool production surface are already implemented and production-verified. Students' Union account access was added later as a separate narrow provider:

1. interactive UCL login and Union-only session capture — passed;
2. live private account surface discovery — passed;
3. reusable-session reads for all eight allowed sections — passed;
4. local MCP acceptance — verify with `npm run verify:union-mcp`;
5. add only `union_status` and `union_account_section` to public relay/reviewer fixtures/privacy docs;
6. redeploy and rerun reviewer + real-user production OAuth acceptance before plugin submission.

## Ordinary Chat acceptance

After the plugin is approved/published and installable on the user's Plus account, acceptance happens in ordinary Chat, not Work:

- [ ] install/connect UCL Study Connector plugin;
- [ ] mention/select it in a normal Chat conversation;
- [ ] `moodle_status` / enrolled courses;
- [ ] course outline/resources;
- [ ] explicit Moodle document read;
- [ ] answer from extracted document with provenance;
- [ ] `document_search` without provider request;
- [ ] `union_status`;
- [ ] real Union memberships from `union_account_section`;
- [ ] real Union bookings/tickets from `union_account_section`;
- [ ] ReadingLists flow;
- [ ] Primo/library flow;
- [ ] Discovery safe-text flow;
- [ ] same plugin usable in a second normal Chat conversation;
- [ ] local companion offline gives explicit unavailable state;
- [ ] expired Moodle/Union session gives explicit re-auth-required state;
- [ ] no auth/session secrets appear in plugin/tool activity.

## Operator UX target

First setup may require install/connect/pairing plus one-time provider sign-ins. Routine use should be:

```text
1. local companion is running
2. user opens ordinary ChatGPT Chat anywhere the plugin is supported
3. user asks a normal UCL study or Union-account question
4. ChatGPT calls the plugin automatically or after @UCL Study Connector selection
```

No Work-mode dependency. No localhost page needs to stay open. No command per query.

## WebMCP's role

WebMCP remains useful for development and debugging only. It is **not** the production transport.

## Definition of done

The user can use ordinary ChatGPT Chat on Plus to converse with their UCL study resources and selected authenticated Students' Union UCL account information through an installed UCL Study Connector plugin. Fresh/private calls are executed on the paired local machine, credentials/session state remain local, and Work/Codex/WebMCP are unnecessary for actual use.
