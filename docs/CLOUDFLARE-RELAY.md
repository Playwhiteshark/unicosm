# Cloudflare relay

The relay ([`relay-worker/`](../relay-worker)) is a Cloudflare Worker that gives web and phone assistants a fixed public HTTPS MCP endpoint. With a computer helper, provider authentication and state stay with the connector on that computer. In the Cloudflare-only way to run it, the Worker also answers the tools itself (see [Built-in runtime](#built-in-runtime-cloudflare-only)).

## Topology

```text
assistant (ChatGPT, claude.ai, ...)
  -> OAuth-protected HTTPS Streamable MCP at the Worker's /mcp
  -> DeviceSession Durable Object for the authenticated relay account
  -> authenticated hibernatable WebSocket opened by the connector (helper)
  -> local Unicosm stdio MCP
```

For the owner account ([`routing.ts`](../relay-worker/src/routing.ts)):

1. a connected helper answers first (within 45 seconds when the Worker has a university set up, otherwise within the whole 90). Its answer stands unless the error means it can't answer now (offline, too slow, a sign-in or module it lacks; the list is in `routing.ts`);
2. then the built-in runtime, when a university has been chosen on `/setup` (or set in the Worker's settings); `connector_status`, `document_cache_status` and `document_search` ask both sides and combine the answers;
3. with neither, the call fails with the helper's "device is offline" error, which for Moodle, Union and timetable tools points to `/setup`.

Before 0.5.0 the relay could also forward every call to an always-on HTTPS runtime (`unicosm server`); that is gone (see [Upgrading from server mode](./RUN-MODES.md#upgrading-from-server-mode)).

A relay serves one student. The only other grant it accepts is the reviewer demo (`REVIEWER_PAIRING_SECRET`), which gets synthetic fixtures. A grant for any other account is refused ("Authenticated relay account is not recognized.") and cannot be refreshed.

Reasons for this shape:

- Cloudflare's MCP stack supports stateless Streamable HTTP through `createMcpHandler()`.
- Durable Objects coordinate the long-lived device WebSocket.
- Hibernatable WebSockets let the connection stay available without an inbound port or firewall rule.
- The Worker gives assistants a fixed public URL while university authentication and provider state remain outside it.

## Authentication

`/mcp` is protected by OAuth 2.1 using Cloudflare's Workers OAuth Provider library: protected-resource discovery, authorization-server discovery, dynamic client registration, S256 PKCE, an explicit pairing page, authorization-code exchange, access tokens and refresh tokens. The only MCP scope is `mcp:read`. After a good pairing code the Worker answers with a short "Returning to <assistant>" page that sends the browser on to the assistant's callback (an instant refresh plus a link), instead of redirecting the form submission. Browsers hold every redirect after a form to the page's `form-action` policy, so a redirect would only work for callbacks listed in advance; this way any MCP client that registers its callback works, including Gemini (whose Google callback forwards again), GitHub Copilot in VS Code (`vscode.dev`) and Cursor (`cursor://`). The pairing form itself may post only to the Worker (`form-action 'self'`), and the callback is the redirect URI the OAuth library matched against the client's registration; `javascript:`, `data:` and similar schemes are refused.

`/device` is authenticated separately with `DEVICE_TOKEN`; assistant OAuth credentials never grant access to that device secret. `PAIRING_SECRET` authorizes the single-user pairing page and the `/setup` pages. OAuth grants and client records use the `OAUTH_KV` namespace. The `AuthLedger` Durable Object limits failed pairing attempts per IP address (10 in 15 minutes). A signed `/setup` link is not single-use: it opens the setup pages until it expires (2 hours), so treat it like the pairing code. Only `PAIRING_SECRET` is required: an unset `DEVICE_TOKEN` or `REVIEWER_PAIRING_SECRET` (or one shorter than 8 characters) never matches, so such a Worker accepts no computer helper or no reviewer sign-in.

With a helper, provider credentials, Moodle cookies, browser state and cached teaching documents stay with the connector, not in the Worker, KV namespace or Durable Objects. In the Cloudflare-only way, the student's Moodle token, Students' Union cookies, Panopto API client and tokens, timetable links, and the text of files and transcripts read in the Worker are kept in the `StudentVault` Durable Object (see below and [`SECURITY.md`](../SECURITY.md#design-and-security-reviews)); browser state is never kept in the Worker.

## Tool surface

The relay exposes an exact assistant-safe allowlist, defined in `src/chatgpt/production-tool-policy.ts` (`PRODUCTION_TOOL_NAMES`) and checked by the verification scripts. It covers `connector_status`, the document cache tools, the `moodle_*` read tools (status, courses, outline, find activity, announcements, grades, quiz results, resources, read resource, recordings and transcripts), `union_status` and `union_account_section`, `reading_list_*`, `library_*`, `repository_record`, `timetable_events`, `timetable_next` and `study_spaces`. Raw/binary resource tools stay excluded. The connector independently enforces the same allowlist and a bounded text-result policy. A helper needs only the core tools (`CORE_PRODUCTION_TOOL_NAMES`: `connector_status`, the document cache tools and the always-registered Moodle tools) to start; approved tools of optional modules that are switched off (recordings, Union, reading lists, library, Discovery, timetable, study spaces) are logged at start, and calls for them get a "not switched on for this university/profile" error.

All exposed tools are read-only with respect to authoritative provider data. Most advertise `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true` and `openWorldHint: false`. `read_resource` and `recording_transcript` instead advertise `readOnlyHint: false` (with `destructiveHint: false`) because a successful read may write extracted text to the disposable document cache (on the computer, or in the Worker's `StudentVault`). The relay's `tools/list` response also advertises the OAuth `mcp:read` security scheme per tool.

## Built-in runtime (Cloudflare only)

[`relay-worker/src/builtin/`](../relay-worker/src/builtin) lets the Worker serve tools without a computer:

| File | What it does |
|---|---|
| `runtime.ts` | `runBuiltin` answers a call in the Worker; `dailyCheck` is the cron job (which side answers is `../routing.ts`) |
| `vault.ts` | `StudentVault` Durable Object: the chosen university, Moodle token and site, union cookies, Panopto API client and tokens, timetable links and parsed timetable, sign-ins in progress, short-lived file IDs, and the document cache |
| `documents.ts` | the document cache: SQLite FTS5 tables in the vault, for `document_search` and `document_cache_status` |
| `panopto.ts` | lecture recordings through the student's own Panopto API client (OAuth authorization code, redirect back to `/setup/recordings/callback`) |
| `timetable.ts` | `timetable_events` and `timetable_next` on the shared timetable service, with links and cache in the vault |
| `pages.ts`, `links.ts` | the `/setup` pages (including the Updates section), their pairing-code unlock, 2-hour signed links and 30-day cookie |
| `version.ts` | the running version, read from the repository's root `package.json` at build time, for `connector_status` and `/setup` |
| `moodle.ts` | Moodle sign-in (pasted app link, bare token, or `login/token.php` where allowed) and the Moodle tools, on the same `TokenMoodleClient` and read-only allowlist as the connector |
| `union.ts` | Students' Union sign-in by pasted return address, and account pages read over plain HTTPS (`union_status` and `union_account_section`; `union_account_overview` stays local-only) |
| `public.ts` | reading lists (Talis) and UCL Discovery through the connector's own providers; library search, record, suggestions and citations on Primo VE's public API (or search on Syracuse); `study_spaces` on the library's public LibCal pages |
| `profiles.ts` | the bundled profiles (`ucl`, `eu-business-school`) and how the university is chosen |

Every relay tool can be served there. Selected Moodle files are converted with Workers AI `toMarkdown` (the `AI` binding). A cron trigger (`23 5 * * *`) checks the Moodle token, keeps the union session in use and refreshes the Panopto token. The sign-ins themselves are described in [`AUTH.md`](./AUTH.md#sign-in-on-a-cloudflare-only-worker).

Two Wrangler configurations deploy the same Worker with the same bindings (`OAUTH_KV`; `DeviceSession`, `AuthLedger` and `StudentVault` Durable Objects; `AI`; the cron trigger). Both also mark the retired `EgressTunnel` Durable Object as deleted, so redeploying a relay made before 0.5.0 removes it:

- [`relay-worker/wrangler.jsonc`](../relay-worker/wrangler.jsonc), the template `unicosm setup relay` copies;
- the root [`wrangler.jsonc`](../wrangler.jsonc), used by the "Deploy to Cloudflare" button. Its KV namespace has no id, so Cloudflare creates one, and only `PAIRING_SECRET` is required ([`.dev.vars.example`](../.dev.vars.example)). `npm run deploy` installs the Worker's dependencies and deploys it.

The Worker is configured for the Workers Free plan (10 ms CPU and 50 subrequests per request, 100,000 requests a day at the time of writing).

`connector_status` and `/setup` say when a newer Unicosm release exists (one request to GitHub, remembered for up to 12 hours; `UNICOSM_UPDATE_CHECK=off` turns it off). Neither Wrangler configuration updates itself: a relay from `unicosm setup relay` is updated by running it again with a newer package, and a copy made by the Deploy button by its Update Unicosm workflow ([`RUN-MODES.md`](./RUN-MODES.md#updates)).

UCL Discovery sometimes answers requests from Cloudflare's addresses with its own Cloudflare bot check; `repository_record` then says so and gives the record link to open directly.

## Verifying a deployment

`npm run verify:relay-worker`, `verify:relay-oauth`, `verify:relay-simulator`, `verify:relay-reviewer` and `verify:production-tools` exercise the relay's transport and OAuth path (see [`TESTING.md`](./TESTING.md)). Together they check that unauthenticated `/mcp` gets an OAuth challenge, discovery and PKCE authorization work, a wrong pairing secret is rejected, an access token lists the exact tool allowlist, a call travels Worker -> Durable Object -> WebSocket -> connector and back, and refresh-token exchange issues a usable access token.
