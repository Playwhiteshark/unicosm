# Cloudflare relay

The relay ([`relay-worker/`](../relay-worker)) is a Cloudflare Worker that gives web and phone assistants a fixed public HTTPS MCP endpoint while provider authentication and state stay with the connector.

## Topology

```text
assistant (ChatGPT, claude.ai, ...)
  -> OAuth-protected HTTPS Streamable MCP at the Worker's /mcp
  -> DeviceSession Durable Object for the authenticated relay account
  -> authenticated hibernatable WebSocket opened by the connector (helper)
  -> local Unicosm stdio MCP
```

An always-on `unicosm server` can sit behind the relay instead of a WebSocket helper (see [`RUN-MODES.md`](./RUN-MODES.md)).

Reasons for this shape:

- Cloudflare's MCP stack supports stateless Streamable HTTP through `createMcpHandler()`.
- Durable Objects coordinate the long-lived device WebSocket.
- Hibernatable WebSockets let the connection stay available without an inbound port or firewall rule.
- The Worker gives assistants a fixed public URL while university authentication and provider state remain outside it.

## Authentication

`/mcp` is protected by OAuth 2.1 using Cloudflare's Workers OAuth Provider library: protected-resource discovery, authorization-server discovery, dynamic client registration, S256 PKCE, an explicit pairing page, authorization-code exchange, access tokens and refresh tokens. The only MCP scope is `mcp:read`.

`/device` is authenticated separately with `DEVICE_TOKEN`; assistant OAuth credentials never grant access to that device secret. `PAIRING_SECRET` authorizes the single-user pairing page. OAuth grants and client records use the `OAUTH_KV` namespace.

Provider credentials, Moodle cookies, browser state and cached teaching documents never belong in the Worker, KV namespace or Durable Object.

## Tool surface

The relay exposes an exact assistant-safe allowlist, defined in `src/chatgpt/production-tool-policy.ts` (`PRODUCTION_TOOL_NAMES`) and checked by the verification scripts. It covers `connector_status`, the document cache tools, the `moodle_*` read tools (status, courses, outline, find activity, announcements, grades, quiz results, resources, read resource, recordings and transcripts), `union_status` and `union_account_section`, `reading_list_*`, `library_*` and `ucl_discovery_record`. Raw/binary resource tools stay excluded. The connector independently enforces the same allowlist and a bounded text-result policy. A helper needs only the core tools (`CORE_PRODUCTION_TOOL_NAMES`: `connector_status`, the document cache tools and the always-registered Moodle tools) to start; approved tools of optional modules that are switched off are logged at start, and calls for them get a "not switched on for this university/profile" error.

All exposed tools are read-only with respect to authoritative provider data. Most advertise `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true` and `openWorldHint: false`. `moodle_read_resource` and `moodle_recording_transcript` instead advertise `readOnlyHint: false` (with `destructiveHint: false`) because a successful read may write extracted text to the disposable local cache. The relay's `tools/list` response also advertises the OAuth `mcp:read` security scheme per tool.

## Verifying a deployment

`npm run verify:relay-worker`, `verify:relay-oauth`, `verify:relay-simulator`, `verify:relay-reviewer` and `verify:production-tools` exercise the relay's transport and OAuth path (see [`TESTING.md`](./TESTING.md)). Together they check that unauthenticated `/mcp` gets an OAuth challenge, discovery and PKCE authorization work, a wrong pairing secret is rejected, an access token lists the exact tool allowlist, a call travels Worker -> Durable Object -> WebSocket -> connector and back, and refresh-token exchange issues a usable access token.

## Additional accounts

The optional `ACCOUNT_REGISTRY` secret (managed by `npm run relay:accounts`) routes additional students' grants to their own runtimes. See [MULTI-ACCOUNT.md](MULTI-ACCOUNT.md).
