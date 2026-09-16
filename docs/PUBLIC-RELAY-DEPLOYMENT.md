# Public relay deployment

The single-user production relay is live at:

```text
https://your-relay.your-account.workers.dev/mcp
```

The local companion connects outward to:

```text
wss://your-relay.your-account.workers.dev/device
```

The Worker holds no UCL/provider credentials. Provider execution, Moodle browser state, Students' Union UCL browser state and the disposable document cache stay on the paired Windows machine.

## What is deployed

```text
OAuth MCP client
  -> HTTPS /mcp
  -> Cloudflare Worker OAuth boundary
       -> local_account: DeviceSession Durable Object -> authenticated WSS /device -> paired local companion
       -> reviewer_demo: deterministic synthetic Worker fixtures only
```

The updated submission build exposes the same assistant-safe 17-tool definitions to both identities. The two Union additions are `union_status` and `union_account_section`; the broader local `union_account_overview` remains blocked from public transport. The reviewer identity exists only to satisfy public plugin review without exposing the user's UCL/Union accounts or requiring the user's laptop to be online.

## Required Cloudflare bindings

`relay-worker/wrangler.jsonc` is the source of truth. The submission-ready production build uses:

- `DEVICE_SESSIONS` Durable Object binding;
- `DeviceSession` as a SQLite-backed Durable Object export;
- `OAUTH_KV` for OAuth provider state;
- required secret `DEVICE_TOKEN` for `/device`;
- required secret `PAIRING_SECRET` for the real user's explicit OAuth pairing approval;
- required secret `REVIEWER_PAIRING_SECRET` as the password for the isolated `reviewer_demo` account;
- `DEV_ACCOUNT_ID` currently set to the single-user account id `local_account`.

`MCP_DEV_TOKEN` belonged to the pre-OAuth transport stage and has been deleted from the live Worker.

## Deployment and secret rotation

Never reuse local `.dev.vars` credentials in production and never commit production secret values.

A new or rotated device credential can be uploaded with:

```powershell
$deviceToken = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$deviceToken | npx wrangler secret put DEVICE_TOKEN
```

The real-user pairing secret can be rotated similarly:

```powershell
$pairingSecret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$pairingSecret | npx wrangler secret put PAIRING_SECRET
```

The reviewer password must be generated independently:

```powershell
$reviewerPassword = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$reviewerPassword | npx wrangler secret put REVIEWER_PAIRING_SECRET
```

After source changes, deploy from `relay-worker/` with:

```powershell
npx wrangler deploy
```

Then verify secret names without revealing values:

```powershell
npx wrangler secret list --format pretty
```

The submission-ready production secret set is:

```text
DEVICE_TOKEN
PAIRING_SECRET
REVIEWER_PAIRING_SECRET
```

## Public OAuth acceptance — real identity

In the repo-root PowerShell, set the retained production credentials and public endpoints without printing secret values:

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

Acceptance requires the companion to connect over `wss://`, OAuth DCR/S256 PKCE/pairing and refresh to succeed, the exact 17 tools plus OAuth metadata/annotations to be present, and `connector_status` to return through the paired local connector before and after refresh.

For the Union provider itself, first prove the local MCP path with:

```powershell
npm run verify:union-mcp
```

That verifier calls `union_status` and all eight permitted `union_account_section` values but prints only redacted paths/content lengths, never private Union account text.

## Public OAuth acceptance — reviewer identity

The reviewer verifier must pass without starting or depending on the device companion:

```powershell
$env:UCL_RELAY_REVIEWER_PAIRING_SECRET = $reviewerPassword
$env:UCL_RELAY_MCP_URL = "https://your-relay.your-account.workers.dev/mcp"
npm run verify:relay-reviewer
```

It verifies reviewer username/password login, wrong-credential rejection, authorization-code + refresh-token flow, all 17 synthetic tool fixtures, three deterministic not-found cases, and a second reviewer-mode call after refresh. `connector_status` must identify `mode: reviewer-demo`.

See `docs/PLUGIN-SUBMISSION-REVIEW.md` for reviewer fixture identifiers and the submission test matrix.

## Security boundaries

- Never commit or paste production token/password values.
- Do not place secret values in `wrangler.jsonc` or source.
- The real-user relay must not receive Moodle/Students' Union cookies, browser profiles, storage state, UCL credentials, cached teaching documents, or authenticated final provider URLs as credentials/session artifacts.
- Returned private Union account text may transit the relay only when the user invokes an allowed read-only Union section tool; it is not intentionally persisted by the relay.
- Public Union access excludes account overview, profile editing, bank details, contact preferences and self-definition.
- Reviewer OAuth grants are isolated to synthetic deterministic fixtures and cannot access `DeviceSession` or real provider data.
- Raw/binary tools remain excluded from the public MCP surface.
- The companion independently enforces the same production tool allowlist and text-only result boundary for the real-user path.
