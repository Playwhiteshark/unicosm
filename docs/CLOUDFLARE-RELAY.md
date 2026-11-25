# Cloudflare relay implementation

The production relay is pinned to Cloudflare and is live at the fixed public HTTPS MCP endpoint.

## Chosen topology

```text
ordinary ChatGPT Chat
  -> UCL Study Connector plugin
  -> OAuth-protected HTTPS Streamable MCP at Cloudflare Worker /mcp
  -> DeviceSession Durable Object for the authenticated relay account
  -> authenticated hibernatable WebSocket from the user's local companion
  -> local UCL Study Connector stdio MCP
```

Reasons:

- Cloudflare's MCP stack supports stateless Streamable HTTP through `createMcpHandler()`.
- Durable Objects coordinate the long-lived device WebSocket.
- Hibernatable WebSockets let the laptop connection remain available without requiring an inbound port or firewall rule.
- The Worker gives the plugin a fixed public HTTPS MCP URL while UCL authentication and provider state remain local.

## Production authentication

`/mcp` is protected by OAuth 2.1 using Cloudflare's Workers OAuth Provider library. The live flow includes protected-resource discovery, authorization-server discovery, dynamic client registration, S256 PKCE, an explicit pairing page, authorization-code exchange, access tokens, and refresh tokens. The only MCP scope is `mcp:read`.

`/device` is separately authenticated with `DEVICE_TOKEN`; ChatGPT/plugin OAuth credentials never grant access to that device secret. `PAIRING_SECRET` authorizes the single-user pairing page. OAuth grants and client records use `OAUTH_KV`.

The obsolete pre-OAuth `MCP_DEV_TOKEN` has been removed from the live Worker. Production secret names are therefore only:

- `DEVICE_TOKEN`;
- `PAIRING_SECRET`.

Provider credentials, Moodle cookies, browser state and cached teaching documents never belong in the Worker, KV namespace or Durable Object.

## Tool surface

The relay exposes the exact assistant-safe 15-tool allowlist:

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

Raw/binary resource tools remain excluded. The companion independently enforces the same allowlist and bounded text-result policy.

All exposed tools are read-only with respect to authoritative UCL, Students' Union and other provider data. Sixteen advertise `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true` and `openWorldHint: false`. `moodle_read_resource` instead advertises `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false` and `openWorldHint: false` because a successful read may write extracted text to the disposable local cache. The relay's `tools/list` response also advertises the OAuth `mcp:read` security scheme per tool for ChatGPT linking and submission scanning.

## Proven acceptance

The following are proven against both local `wrangler dev` and the live public Worker:

1. unauthenticated `/mcp` receives an OAuth challenge;
2. protected-resource and authorization-server discovery succeed;
3. DCR plus S256 PKCE authorization succeeds;
4. a wrong pairing secret is rejected and the correct secret approves the grant;
5. access-token MCP calls list the exact 15 tools;
6. `connector_status` travels Worker -> Durable Object -> WebSocket -> local stdio connector and back;
7. refresh-token exchange issues a new usable access token;
8. the same round trip succeeds after refresh;
9. no provider request is needed for the transport acceptance call;
10. removing the obsolete `MCP_DEV_TOKEN` does not affect the OAuth path.

The next gate is ChatGPT plugin submission hardening and reviewer-safe test data, not relay transport implementation.

## Additional accounts

The optional `ACCOUNT_REGISTRY` secret (managed by `npm run relay:accounts`) routes additional students' grants to their own runtimes. Owner variables are unchanged. See [MULTI-ACCOUNT.md](MULTI-ACCOUNT.md).
