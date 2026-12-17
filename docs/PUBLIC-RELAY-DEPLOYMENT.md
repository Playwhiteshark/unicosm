# Public relay deployment

A deployed relay is served at:

```text
https://<relay-host>/mcp
```

The connector's helper connects outward to:

```text
wss://<relay-host>/device
```

With a paired helper or always-on server, the Worker holds no provider credentials: provider execution, Moodle browser state, Students' Union UCL browser state and the disposable document cache stay on that machine. (The Cloudflare-only way keeps sign-ins and a document cache in the Worker's own `StudentVault`; see [`RUN-MODES.md`](./RUN-MODES.md#cloudflare-only-no-computer).)

## What is deployed

```text
OAuth MCP client
  -> HTTPS /mcp
  -> Cloudflare Worker OAuth boundary
       -> local_account: DeviceSession Durable Object -> authenticated WSS /device -> paired helper
       -> reviewer_demo: deterministic synthetic Worker fixtures only
```

The relay exposes the same assistant-safe tool definitions to both identities (the allowlist is `PRODUCTION_TOOL_NAMES` in `src/chatgpt/production-tool-policy.ts`). The Union tools are `union_status` and `union_account_section`; the broader local `union_account_overview` remains blocked from public transport. The reviewer identity exists only to satisfy a public plugin review without exposing a real student's accounts or requiring any computer to be online.

## Required Cloudflare bindings

`relay-worker/wrangler.jsonc` is the source of truth (`unicosm setup relay` writes your own copy, with your Worker name and KV id, to `<settings folder>/relay/wrangler.jsonc`; `deploy/cloud-run/deploy.ps1` uses `relay-worker/wrangler.local.jsonc` if you keep one there, which is gitignored). The production build uses:

- `DEVICE_SESSIONS` Durable Object binding;
- `DeviceSession` as a SQLite-backed Durable Object export;
- `OAUTH_KV` for OAuth provider state;
- secret `DEVICE_TOKEN` for `/device` (without it, no computer helper can connect);
- required secret `PAIRING_SECRET` for the real user's explicit OAuth pairing approval;
- secret `REVIEWER_PAIRING_SECRET` as the password for the isolated `reviewer_demo` account (without it, the reviewer account can't sign in);
- `DEV_ACCOUNT_ID`, set to the single-user account id `local_account`;
- `STUDENT_VAULT` Durable Object, the `AI` (Workers AI) binding and the daily cron trigger, used by the built-in Cloudflare-only runtime (see [`CLOUDFLARE-RELAY.md`](./CLOUDFLARE-RELAY.md#built-in-runtime-cloudflare-only)).

The pre-OAuth `MCP_DEV_TOKEN` is obsolete and must not be set on a production Worker.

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

The production secret set is:

```text
DEVICE_TOKEN
PAIRING_SECRET
REVIEWER_PAIRING_SECRET
```

## Public OAuth acceptance: real identity

In the repo-root PowerShell, set your production credentials and public endpoints without printing secret values:

```powershell
$env:UCL_RELAY_ACCOUNT_ID = "local_account"
$env:UCL_RELAY_DEVICE_TOKEN = $prodDeviceToken
$env:UCL_RELAY_PAIRING_SECRET = $prodPairingSecret
$env:UCL_RELAY_WS_URL = "wss://<relay-host>/device"
$env:UCL_RELAY_MCP_URL = "https://<relay-host>/mcp"
```

Run:

```powershell
npm run verify:relay-oauth
```

Acceptance requires the helper to connect over `wss://`, OAuth DCR/S256 PKCE/pairing and refresh to succeed, the exact tool allowlist plus OAuth metadata/annotations to be present, and `connector_status` to return through the paired connector before and after refresh.

For the Union provider itself, first prove the local MCP path with:

```powershell
npm run verify:union-mcp
```

That verifier calls `union_status` and all eight permitted `union_account_section` values but prints only redacted paths/content lengths, never private Union account text.

## Public OAuth acceptance: reviewer identity

The reviewer verifier must pass without starting or depending on a connected helper:

```powershell
$env:UCL_RELAY_REVIEWER_PAIRING_SECRET = $reviewerPassword
$env:UCL_RELAY_MCP_URL = "https://<relay-host>/mcp"
npm run verify:relay-reviewer
```

It verifies reviewer username/password login, wrong-credential rejection, authorization-code + refresh-token flow, a synthetic fixture for every allowlisted tool, three deterministic not-found cases, and a second reviewer-mode call after refresh. `connector_status` must identify `mode: reviewer-demo`.

See `docs/history/PLUGIN-SUBMISSION-REVIEW.md` for reviewer fixture identifiers and the submission test matrix.

## Security boundaries

- Never commit or paste production token/password values.
- Do not place secret values in `wrangler.jsonc` or source.
- The real-user relay must not receive Moodle/Students' Union cookies, browser profiles, storage state, university credentials, cached teaching documents, or authenticated final provider URLs as credentials/session artifacts.
- Returned private Union account text may transit the relay only when the user invokes an allowed read-only Union section tool; it is not intentionally persisted by the relay.
- Public Union access excludes account overview, profile editing, bank details, contact preferences and self-definition.
- Reviewer OAuth grants are isolated to synthetic deterministic fixtures and cannot access `DeviceSession` or real provider data.
- Raw/binary tools remain excluded from the public MCP surface.
- The connector independently enforces the same production tool allowlist and text-only result boundary for the real-user path.
