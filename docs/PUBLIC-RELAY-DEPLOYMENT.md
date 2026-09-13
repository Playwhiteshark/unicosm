# Public relay deployment

This is the first single-user internet deployment of the ordinary-Chat transport. It proves that the existing local companion can stay connected outward to a public HTTPS/WSS relay while the relay itself holds no UCL/provider credentials.

This stage still uses temporary bearer-token authentication. It is not the final plugin pairing/authentication model.

## What is deployed

```text
remote MCP client
  -> https://<worker>.workers.dev/mcp
  -> Cloudflare Worker
  -> DeviceSession Durable Object
  -> wss://<worker>.workers.dev/device
  -> paired local companion
  -> local UCL Study Connector stdio MCP
```

The Worker exposes only the assistant-safe production tool allowlist. Provider execution stays on the paired Windows machine.

## Required Cloudflare bindings

`relay-worker/wrangler.jsonc` is the source of truth. It declares:

- `DEVICE_SESSIONS` Durable Object binding;
- `DeviceSession` as a SQLite-backed Durable Object export;
- required secrets `DEVICE_TOKEN` and `MCP_DEV_TOKEN`;
- current single-user account id `local_account`.

The required-secret declaration makes local development warn when a secret is absent and makes deployment fail if either production secret is not configured.

## First deployment

From `relay-worker/`:

```powershell
npm install
npx wrangler login
```

Generate fresh production-only tokens in PowerShell. Do not reuse the local `.dev.vars` tokens:

```powershell
$deviceToken = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$mcpToken    = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
```

For the first deploy, upload both required secrets atomically with the Worker. `.env.production` is covered by the repository's `.env.*` ignore rule and must never be committed:

```powershell
@"
DEVICE_TOKEN=$deviceToken
MCP_DEV_TOKEN=$mcpToken
"@ | Set-Content -Encoding utf8 ".env.production"

npx wrangler deploy --secrets-file .env.production
Remove-Item ".env.production"
```

Cloudflare supports `--secrets-file` on `wrangler deploy`, so the initial Worker version and both required encrypted secrets are created together. Later rotations can use `wrangler secret put` normally.

Wrangler prints the public `workers.dev` URL. Record only the URL, never the token values.

## Public round-trip acceptance

In the repo-root PowerShell that will run the verifier, set:

```powershell
$env:UCL_RELAY_ACCOUNT_ID = "local_account"
$env:UCL_RELAY_DEVICE_TOKEN = $deviceToken
$env:UCL_RELAY_MCP_DEV_TOKEN = $mcpToken
$env:UCL_RELAY_WS_URL = "wss://<worker-host>/device"
$env:UCL_RELAY_MCP_URL = "https://<worker-host>/mcp"
```

Then run:

```powershell
npm run verify:relay-worker
```

Acceptance requires:

- companion connects over `wss://`;
- remote MCP lists the exact approved tool surface;
- `connector_status` returns through the public relay;
- `document_search` returns through the public relay;
- verifier reports `providerRequestsPerformed: false`.

Only after this passes should plugin authentication/pairing replace the temporary bearer tokens.

## Security boundaries

- Never commit or paste production token values.
- Do not place token values in `wrangler.jsonc` or source.
- Delete the temporary `.env.production` immediately after the successful deploy.
- The relay must not receive Moodle cookies, browser profiles, storage state, UCL credentials, cached teaching documents, or authenticated final Moodle URLs.
- Raw/binary tools remain excluded from the public MCP surface.
- The companion independently enforces the same production tool allowlist and text-only result boundary.
