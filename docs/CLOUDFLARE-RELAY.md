# Cloudflare relay implementation

The production relay is now pinned to Cloudflare rather than left vendor-neutral.

## Chosen topology

```text
ordinary ChatGPT Chat
  -> UCL Study Connector plugin
  -> HTTPS Streamable MCP at Cloudflare Worker /mcp
  -> DeviceSession Durable Object for the authenticated relay account
  -> hibernatable WebSocket from the user's local companion
  -> local UCL Study Connector stdio MCP
```

Reasons:

- Cloudflare's current MCP guidance recommends stateless `createMcpHandler()` for new remote MCP servers.
- Durable Objects are designed for long-lived WebSocket coordination.
- Hibernatable WebSockets keep the laptop connection alive while allowing the Durable Object to sleep when idle.
- The Worker gives the plugin a fixed public HTTPS MCP URL while the laptop still needs no inbound port or firewall rule.

## Vertical slice

`relay-worker/` is the first deployable slice. It deliberately exposes only `connector_status` and uses two development bearer secrets:

- `MCP_DEV_TOKEN` protects `/mcp` during pre-OAuth development.
- `DEVICE_TOKEN` authenticates the local companion WebSocket at `/device`.

`DEV_ACCOUNT_ID` is a single development account name. None of these development mechanisms are the final plugin authentication design.

The Durable Object holds the live device socket and forwards one bounded request to it. Provider credentials and Moodle state never belong in the Worker or Durable Object.

## Production authentication

Before connecting ChatGPT, replace the development MCP bearer with OAuth 2.1. Cloudflare's current MCP stack supports OAuth-protected Streamable HTTP servers. The authenticated principal becomes the relay account key used to select the correct Durable Object.

The device credential remains a separate credential issued during explicit device pairing. ChatGPT/plugin authentication must never grant direct access to the local device secret.

## Tool definitions

The remote MCP server ultimately needs stable schemas even when the laptop is offline. Do not hand-maintain a second tool catalog.

Planned approach:

1. generate an assistant-safe tool manifest from the real local MCP `listTools()` output;
2. commit the generated manifest;
3. CI regenerates and compares it so schema drift fails visibly;
4. the Cloudflare Worker registers tools from that manifest;
5. raw-resource tools excluded by the production policy remain absent.

The current vertical slice hard-codes only `connector_status` so the transport can be proven before manifest generation is added.

## Deployment gate

Do not publish the relay as a ChatGPT plugin yet. First prove:

1. relay Worker builds in CI;
2. local companion connects to `/device`;
3. MCP Inspector calls remote `connector_status` through `/mcp`;
4. the call reaches the real local stdio connector and returns through the Durable Object;
5. device offline and timeout states are explicit;
6. OAuth replaces the temporary MCP development bearer.
