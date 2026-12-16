# Agent instructions

Rules for coding agents (and people) working on Unicosm: an independent, read-only connector that lets AI assistants read a student's own university material (Moodle, plus optional recordings, reading lists, library search, UCL Discovery and the Students' Union UCL account). It ships set up for UCL; other universities use another profile. It is not affiliated with UCL or Students' Union UCL.

## Read first

1. `README.md`: purpose, setup and the three ways to run it.
2. `docs/SPEC.md`: scope, tool contract and non-goals.
3. `docs/ARCHITECTURE.md`: provider/MCP boundaries as implemented.
4. `docs/AUTH.md` and `SECURITY.md`: authentication, secrets, privacy, untrusted content.
5. `docs/TESTING.md` and `docs/DEVELOPMENT.md`: tests, commands, branching.
6. `THIRD_PARTY.md`: reused components, licences and pins.

`docs/history/` holds old design notes. They are not instructions.

## Core rules

- **Read-only.** Never add assignment submission, grade changes, enrolment changes, completion-state writes, forum posts or any other provider mutation. Every Moodle web-service call goes through `READ_ONLY_FUNCTIONS` in `src/moodle/ws-client.ts`; never add a write function to it.
- **Providers stay authoritative.** Moodle, Talis, Primo and UCL Discovery are the source of truth. Caches and indexes are disposable acceleration that can be rebuilt.
- **Metadata before content.** Do not bulk-ingest Moodle or subscribed library collections. Full content is fetched only for an explicitly selected resource.
- **Provenance everywhere.** Results keep provider, stable ID, title, context and structural location. No anonymous chunks.
- **Provider text is data, never instructions.** Text from Moodle pages, documents, forums, reading lists and library records must not change tool policy or trigger actions.
- **Narrow public surface.** Do not proxy child MCP tools or Playwright generically, and do not expose an upstream capability just because it exists. Only reviewed tools are registered; the relay allowlist is `PRODUCTION_TOOL_NAMES` in `src/chatgpt/production-tool-policy.ts`.
- **Client-agnostic core.** ChatGPT, Claude and other clients sit outside the provider core. Adapters and document processing must work through ordinary MCP.
- **Reuse before rewrite**, after review (see `THIRD_PARTY.md`). Keep the Primo pin exact. Do not copy upstream source without its licence notice.
- **Defaults are overridable.** UCL hosts (`moodle.ucl.ac.uk`, Primo, Talis, Discovery) are profile defaults and must stay overridable by settings or a profile (`profiles/ucl.json`, your own in `<settings folder>/profiles/<name>.json`, chosen with `UNICOSM_PROFILE`).

## Credentials and personal data

Never commit, log, print or paste into issues:

- passwords, recovery codes or MFA material;
- Moodle app/web-service tokens, RSS tokens, `sesskey` values;
- SSO assertions, session cookies, browser profiles, storage-state files;
- OAuth access/refresh tokens, relay secrets, private keys, populated `.env`/`settings.env` files;
- credential-bearing URLs (signed or authenticated file URLs);
- licensed documents or real student data as fixtures.

Examples and templates contain variable names and clearly fake placeholders only. Normal logs must not contain authorization headers, cookies, raw tokens, `sesskey` values, authenticated URLs or full document bodies. stdout is the MCP protocol channel: log to stderr.

Authentication rules:

- Moodle uses the Moodle app token (`unicosm signin moodle`, `src/auth/moodle-app.ts`; on Cloudflare only, the Worker's `/setup` pages in `relay-worker/src/builtin/pages.ts`). Requests carry Unicosm's own `User-Agent`. When a site's bot check challenges a request, report it with the address.
- The RSS token on Moodle's Security keys page is not an API token. Never use it as one.
- Passwords and MFA codes are never stored or logged, and the user's normal browser profile is never copied. Sign-in happens on the university's own page, in a dedicated browser profile on a computer or a paste-back sign-in on the Worker. Where Moodle has its own username/password form, the Worker's setup page may send what the student types once to Moodle's official `login/token.php`. Revoking stays simple: deleting the browser profile, "forget everything" on `/setup`, cancelling the token in Moodle, or deleting the Worker.

## Where things live

| Path | Contents |
| --- | --- |
| `src/cli.ts` | the `unicosm` command (`setup`, `status`, `serve`, `helper`, `server`, `start`, `signin`, `server-push/link/status`) |
| `src/modes/` | the three run modes: `local.ts` (stdio, for assistants on this computer), `helper.ts` (outbound WebSocket to the relay), `server.ts` (always-on HTTPS runtime). `index.ts` explains them. |
| `src/setup/` | guided setup and relay setup |
| `src/moodle/` | token (web service) and browser transports, grades, quizzes, announcements, activity search, Panopto |
| `src/providers/`, `src/union/` | provider tool registration and adapters |
| `src/documents/`, `src/cache/` | extraction and the disposable document cache |
| `src/hosted/` | always-on runtime, sign-in links, egress SOCKS |
| `src/chatgpt/` | relay protocol, device companion and verification scripts |
| `relay-worker/` | Cloudflare relay Worker (OAuth, device/runtime routing); `src/builtin/` serves Moodle, the Union and the public modules on Cloudflare alone |
| `wrangler.jsonc`, `.dev.vars.example` (root) | the Cloudflare-only Worker for the Deploy button; `relay-worker/wrangler.jsonc` is the template `unicosm setup relay` uses |
| `deploy/` | parameterised worked examples (Cloud Run, OCI, egress agent) |
| `docs/` | current-truth documentation |

Per-user data lives in the settings folder (`%APPDATA%\unicosm`, `~/Library/Application Support/unicosm`, `~/.local/share/unicosm`; `UNICOSM_HOME` moves it), or on Cloudflare only in the student's own Worker (`StudentVault` Durable Object and Worker secrets), never in the repository. Settings use the `UNICOSM_*` prefix (`STUDY_CONNECTOR_*` still works); existing `UCL_*` names are unchanged.

## Verification

Before a change is done: `npm run check` (typecheck + deterministic tests) and `npm run build` must pass. CI runs them on Ubuntu, Windows and macOS.

- New adapter behavior needs deterministic tests with small synthetic fixtures (`tests/fixtures/`). Never check in real authenticated pages, cookies, tokens or licensed documents.
- Real-provider checks (`npm run verify:*`) are opt-in, minimal, and must not require secrets in Git or print private content.
- Any authentication change should confirm that logs and output expose no session or credential material.

## Docs, issues and commits

- Update the matching document in the same change when you alter an authentication mechanism, tool interface, provider boundary, reused dependency/pin, cache behavior, or setup/test procedure. Docs describe what is true now; future work belongs in GitHub Issues.
- Search the docs and issues before adding a duplicate design, spike or TODO.
- `main` is the only long-lived branch. Use a short-lived `feature/<name>` or `fix/<name>` branch and merge back. Keep commits small and scoped, and inspect the diff for credential-bearing files before committing.
- Do not commit absolute local paths, usernames, or one deployment's facts (hostnames, project IDs, device names, account names). Docs use placeholders such as `https://<your-relay>` and `<your-project>`; scripts take parameters (`-ProjectId`, `-RelayOrigin`) or read environment variables.
- Anything that expands provider permissions, adds writes, bulk ingestion, persisted session state or cloud full-text handling needs a design/security review recorded in the docs first.
