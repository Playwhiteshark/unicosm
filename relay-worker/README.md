# Relay Worker

Development vertical slice for the ordinary-Chat UCL Study Connector path.

Architecture:

```text
remote MCP client
  -> Cloudflare Worker /mcp
  -> DeviceSession Durable Object
  -> outbound WebSocket held by the local companion
  -> local UCL Study Connector stdio MCP server
```

This first slice exposes only `connector_status`. It is intentionally protected by development bearer tokens and is **not** ready for ChatGPT plugin publication. OAuth and the full generated tool manifest come later.

## Local development

Create `relay-worker/.dev.vars` locally (never commit it):

```text
MCP_DEV_TOKEN=<random development token>
DEVICE_TOKEN=<different random development token>
```

`DEV_ACCOUNT_ID` defaults to `local_account` in `wrangler.jsonc`.

Then:

```powershell
cd relay-worker
npm install
npm run dev
```

The Worker exposes:

- `GET /healthz` — non-sensitive service health.
- `/mcp` — Streamable HTTP MCP endpoint; development bearer required.
- `/device` — WebSocket endpoint for the paired local companion; development bearer plus `x-ucl-account` required.

## Secrets

For a deployed development Worker, set the two bearer values with Wrangler secrets rather than `vars`:

```powershell
npx wrangler secret put MCP_DEV_TOKEN
npx wrangler secret put DEVICE_TOKEN
```

Do not put UCL credentials, Moodle browser state, provider tokens, or extracted teaching material in Worker variables or Durable Object storage.

## Production follow-up

Before any ChatGPT plugin use:

1. replace the development MCP bearer with OAuth 2.1 authentication;
2. map the authenticated plugin identity to a relay account;
3. replace the single development account binding with authenticated account routing;
4. expose the generated assistant-safe tool manifest rather than only `connector_status`;
5. keep the local device credential separate from ChatGPT/plugin authentication;
6. verify that relay logs contain metadata only, not study content.
