# Source tree

TypeScript for Node.js 22, built with `npm run build` into `dist/`. The `unicosm` command is `src/cli.ts`; the MCP server is `src/index.ts`. [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) explains how the parts fit together.

| Path | Contents |
|---|---|
| `cli.ts` | the `unicosm` command: `setup`, `status`, `serve`, `helper`, `server`, `start`, `signin`, `server-push`/`server-link`/`server-status` |
| `index.ts` | the MCP server (stdio): `connector_status`, the document cache tools, Moodle, and the optional modules the profile and settings switch on |
| `config.ts` | settings → the running configuration (which modules, Moodle token source, library type, Primo and Syracuse settings) |
| `load-settings.ts`, `paths.ts` | reading `settings.env` (and a development `.env`); the settings folder and the files in it |
| `profiles.ts` | university profiles (`profiles/*.json`, or your own in `<settings folder>/profiles/`) |
| `status.ts` | `unicosm status` |
| `updates.ts` | "is there a newer release?" for `connector_status` and the Worker's `/setup` page (shared with `relay-worker/`) |
| `modes/` | the three ways to run it: `local.ts` (stdio), `helper.ts` (outbound WebSocket to the relay), `server.ts` (always-on HTTPS); `index.ts` describes them |
| `setup/` | guided setup (`wizard.ts`), relay setup (`relay.ts`), adding Unicosm to assistants (`assistants.ts`), starting the helper at login (`autostart.ts`), `settings.env` writing, prompts |
| `auth/` | sign-in commands (`moodle-app.ts`, `moodle-browser.ts`, `union-browser.ts`), the Moodle app-link parser shared with the Worker, and opt-in real-account verifiers and diagnostics (`npm run verify:*`, `diagnose:*`) |
| `moodle/` | `ws-client.ts` (Moodle web services with the read-only allowlist `READ_ONLY_FUNCTIONS`), `token-client.ts` (Moodle tools over the app token), `browser-client.ts` (the browser fallback), `panopto.ts` (recordings on a computer), and shared parsers for grades, quizzes, announcements and activity search |
| `providers/` | MCP tool registration per provider: Moodle, Talis reading lists, Primo, Syracuse, UCL Discovery, the Students' Union |
| `union/` | the Students' Union account reader (browser session) |
| `timetable/` | `ical.ts` (calendar parsing with ical.js), `service.ts` (the timetable tools, shared with the Worker), `local.ts` (calendar links in the settings folder, `unicosm signin timetable`) |
| `library/` | runtime-agnostic clients with no Node or MCP imports, also used by the Worker: `syracuse.ts`, `libcal.ts` and `study-spaces.ts` (`study_spaces`), `citations.ts` (Primo citations) |
| `browser/` | choosing the browser, its idle close, and the optional SOCKS proxy |
| `documents/`, `cache/` | text extraction from selected files, and the disposable local document cache with `document_search` |
| `hosted/` | the always-on `unicosm server` runtime: sign-in links, state storage, `server-push`, and the egress tunnel's SOCKS listener and protocol |
| `chatgpt/` | the relay protocol, the helper's device companion, the relay tool allowlist (`production-tool-policy.ts`) and relay verification scripts |
| `mcp/` | the client for child MCP servers (the pinned Primo server) |

The rules the code follows (read-only, providers authoritative, metadata before content, provenance, provider text is data) are in [`AGENTS.md`](../AGENTS.md).
