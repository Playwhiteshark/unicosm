# Relay Worker

The Cloudflare Worker that gives web and phone assistants an address for Unicosm. It serves one student (the owner, `DEV_ACCOUNT_ID`) plus the synthetic reviewer demo, and refuses any other grant.

```text
assistant (claude.ai, ChatGPT, phone apps)
  -> OAuth-protected Streamable HTTP MCP at /mcp
  -> DeviceSession Durable Object -> WebSocket opened by `unicosm helper` -> local Unicosm
     (first, when a helper is connected), and/or
     the Worker itself (src/builtin/, Cloudflare only; see src/routing.ts)
```

The full description is in [`docs/CLOUDFLARE-RELAY.md`](../docs/CLOUDFLARE-RELAY.md); the ways to run it are in [`docs/RUN-MODES.md`](../docs/RUN-MODES.md).

## Endpoints

- `/mcp`: the MCP endpoint. OAuth 2.1 with PKCE; a new assistant is approved once with the pairing code (`PAIRING_SECRET`).
- `/device`: the WebSocket for the computer helper, authenticated with `DEVICE_TOKEN` and the `x-ucl-account` header. Without `DEVICE_TOKEN` no helper can connect.
- `/setup`: the Cloudflare-only setup pages (university, Moodle, the Students' Union, timetable link, lecture recordings), opened with the pairing code or a 2-hour signed link.
- `/healthz`: non-sensitive health.

## Deploying

- From a computer: `unicosm setup relay` copies [`wrangler.jsonc`](wrangler.jsonc) to your settings, creates the KV namespace, sets `DEVICE_TOKEN`, `PAIRING_SECRET` and `REVIEWER_PAIRING_SECRET`, and deploys.
- Without a computer: the "Deploy to Cloudflare" button in the [README](../README.md#without-a-computer) uses the root `wrangler.jsonc`, where only `PAIRING_SECRET` is required.

Both have the same bindings: `OAUTH_KV`; the `DeviceSession`, `AuthLedger` and `StudentVault` Durable Objects; `AI` (Workers AI, for converting Moodle files); and a daily cron trigger. Both mark the retired `EgressTunnel` Durable Object (server mode, before 0.5.0) as deleted, so redeploying an older relay removes it.

## Local development

```powershell
cd relay-worker
npm install
npm run dev
```

Put local secrets (`PAIRING_SECRET`, and `DEVICE_TOKEN` to test a helper) in `relay-worker/.dev.vars`, never committed. `npm run typecheck` and `npm run build` (a dry-run deploy) check the Worker; the Worker imports shared code from `../src`, so install the main package too.

## What it stores

With a helper alone, the Worker keeps only OAuth grants and client records. In the Cloudflare-only way, the `StudentVault` Durable Object in the student's own account also keeps their sign-ins, timetable links and the text of files and transcripts they read; see [`SECURITY.md`](../SECURITY.md#design-and-security-reviews). Logs must contain metadata only, never tokens, cookies, calendar links or study content.
