# Public relay deployment

The single-user production relay is live at:

```text
https://your-relay.your-account.workers.dev/mcp
```

The local companion connects outward to:

```text
wss://your-relay.your-account.workers.dev/device
```

The Worker holds no UCL/provider credentials. Provider execution, Moodle browser state and the disposable document cache stay on the paired Windows machine.

## What is deployed

```text
OAuth MCP client
  -> HTTPS /mcp
  -> Cloudflare Worker OAuth boundary
  -> DeviceSession Durable Object
  -> authenticated WSS /device
  -> paired local companion
  -> local UCL Study Connector stdio MCP
```

The Worker exposes only the assistant-safe production tool allowlist.

## Required Cloudflare bindings

`relay-worker/wrangler.jsonc` is the source of truth. Production uses:

- `DEVICE_SESSIONS` Durable Object binding;
- `DeviceSession` as a SQLite-backed Durable Object export;
- `OAUTH_KV` for OAuth provider state;
- required secret `DEVICE_TOKEN` for `/device`;
- required secret `PAIRING_SECRET` for explicit OAuth pairing approval;
- `DEV_ACCOUNT_ID` currently set to the single-user account id `local_account`.

`MCP_DEV_TOKEN` belonged to the pre-OAuth transport stage and has been deleted from the live Worker.

## Deployment and secret rotation

Never reuse local `.dev.vars` credentials in production and never commit production secret values.

A new or rotated device credential can be uploaded with:

```powershell
$deviceToken = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$deviceToken | npx wrangler secret put DEVICE_TOKEN
```

A pairing secret can be rotated similarly:

```powershell
$pairingSecret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$pairingSecret | npx wrangler secret put PAIRING_SECRET
```

After source changes, deploy from `relay-worker/` with:

```powershell
npx wrangler deploy
```

Then verify secret names without revealing values:

```powershell
npx wrangler secret list --format pretty
```

The expected production secret set is only `DEVICE_TOKEN` and `PAIRING_SECRET`.

## Public OAuth acceptance

In the repo-root PowerShell, set the retained production credentials and public endpoints without printing the secret values:

```powershell
$env:UCL_RELAY_ACCOUNT_ID = "local_account"
$env:UCL_RELAY_DEVICE_TOKEN = $prodDeviceToken
$env:UCL_RELAY_PAIRING_SECRET = $prodPairingSecret
$env:UCL_RELAY_WS_URL = "wss://your-relay.your-account.workers.dev/device"
$env:UCL_RELAY_MCP_URL = "https://your-relay.your-account.workers.dev/mcp"
```

Run:

```powershell
npm run verify:relay-oauth
```

Acceptance requires:

- companion connects over `wss://`;
- unauthenticated MCP discovery starts OAuth correctly;
- DCR, S256 PKCE and pairing complete;
- a wrong pairing code is rejected;
- access and refresh tokens both work;
- remote MCP lists the exact 15 approved tools and their OAuth security metadata;
- `connector_status` returns through the public relay before and after refresh;
- verifier reports `providerRequestsPerformed: false`.

The production OAuth round trip has been proven successfully. Re-run this verifier after any authentication, tool-metadata or relay transport change.

## Security boundaries

- Never commit or paste production token values.
- Do not place token values in `wrangler.jsonc` or source.
- The relay must not receive Moodle cookies, browser profiles, storage state, UCL credentials, cached teaching documents, or authenticated final Moodle URLs.
- Raw/binary tools remain excluded from the public MCP surface.
- The companion independently enforces the same production tool allowlist and text-only result boundary.
