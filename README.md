# Study Connector (UCL)

A read-only connector that lets AI assistants (Claude, ChatGPT, Codex, Cursor and other MCP clients) read your own university study material: Moodle courses, files, deadlines, announcements, grades and quiz results, plus optional lecture recordings, reading lists, library search and your Students' Union account. It was built for UCL and works with any Moodle site for the Moodle parts.

It never submits, posts, enrols or changes anything, and it only ever sees what your own account can see.

> **Not affiliated with UCL or Students' Union UCL.** This is an independent student project. It signs in as you through your university's normal login page and reads only your own pages. The Students' Union module works only with Students' Union UCL.

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer.

```powershell
git clone https://github.com/Playwhiteshark/UCL-Study-Connector.git
cd UCL-Study-Connector
npm ci
npm run setup
```

`npm run setup` (the same as `study-connector setup` once linked with `npm link`) asks one thing at a time:

1. your Moodle address (UCL by default) and time zone;
2. which modules to include;
3. which installed browser to use for recordings and the Union (see [Browser](#browser));
4. how you'll use it (see [Ways to run it](#ways-to-run-it));
5. signs you in: a window opens at your university's normal login page, you sign in as usual and it closes itself. Your password is never seen or stored;
6. offers to add the connector to Claude Desktop, Claude Code, Codex or Cursor on this computer (each one only if you say yes, with a backup of its config), and prints a snippet for anything else;
7. for web and phone use, sets up your relay.

`study-connector status` shows what is set up at any time, without showing any secrets.

## Ways to run it

| | Who can use it | What runs where | Extra you need |
|---|---|---|---|
| **1. Just this computer** | Assistants installed on this computer | They start `study-connector serve` themselves | Nothing |
| **2. Web and phone, while this computer is on** | Also claude.ai, ChatGPT and their phone apps | Our relay (a Cloudflare Worker) + `study-connector helper` on this computer | A free Cloudflare account |
| **3. Always on** | The same, with this computer off | The same relay + the connector on a machine that is always on | A machine you run |

Each way adds to the one before. Modes 2 and 3 use **the relay**, which is part of this project (`relay-worker/`): it gives web assistants an address, handles their sign-in (OAuth with a pairing code only you know), and passes each call to your computer or your always-on machine over a connection that machine opens. It stores no university passwords or files. `study-connector setup relay` deploys your own copy to your Cloudflare account and connects this computer to it. See [docs/RUN-MODES.md](docs/RUN-MODES.md) for details.

**Always on.** The connector does not care what machine it runs on. It needs:

- Node.js 22 and a Chromium-family browser (or Docker, using `Dockerfile.hosted`, which includes both);
- a display for the browser when signing in, or Xvfb (the container images include it);
- an outbound internet connection. No inbound port is needed if it runs `study-connector helper`.

Setting that machine up is up to you. `deploy/` holds worked examples, not requirements: Google Cloud Run (`deploy/cloud-run`, which also adds phone-friendly sign-in links through `study-connector server`), Oracle Cloud (`deploy/oci`) and a Raspberry Pi that lends a home connection (`deploy/pi-egress`).

## Browser

Moodle itself needs no browser: it uses Moodle's own app sign-in and API. Lecture recordings and the Students' Union need one, because those sites have no API for students.

- The connector **uses a browser you already have**: Microsoft Edge, Google Chrome, Brave or Chromium. It never installs one over another, and never changes your default browser.
- It always runs **hidden**, with **its own separate profile**. Your normal browser windows, tabs, history and logins are never touched. The only visible window is the sign-in window, when you sign in.
- `STUDY_CONNECTOR_BROWSER` chooses: `auto` (default: Edge on Windows, Chrome on macOS and Linux, then whatever else is installed), `edge`, `chrome`, `brave`, `chromium`, or the full path to a Chromium-based browser.
- Only if none is installed does setup offer to download a private copy of Chromium (about 150 MB, no shortcut, not your default browser), and only after you say yes.
- Firefox and Safari can't be used: the browser automation works with Chromium-family browsers.

## Settings

Settings live in one file in your user folder, written by setup and safe to edit:

| System | Folder |
|---|---|
| Windows | `%APPDATA%\study-connector` |
| macOS | `~/Library/Application Support/study-connector` |
| Linux | `~/.local/share/study-connector` (or `$XDG_DATA_HOME`) |

The folder holds `settings.env`, the saved sign-ins (the Moodle app token and the separate browser profiles) and the document cache. Treat it like a password: never share or commit it. `STUDY_CONNECTOR_HOME` moves the whole folder. A `.env` in the project folder is also read and wins over `settings.env` (handy for development). A clone that already has a `.local` folder keeps using it. Every setting is listed in [`examples/settings.example.env`](examples/settings.example.env).

**Another university.** Set `UCL_MOODLE_URL` to your Moodle. Moodle and recordings (if your Moodle uses Panopto) work as they are. Reading lists, the library and Discovery point at UCL's services unless you change their addresses (`UCL_READING_LISTS_BASE_URL`, `PRIMO_*`, `UCL_DISCOVERY_BASE_URL`), and the Union module is UCL-only. For always-on use through a home connection, set `STUDY_CONNECTOR_EGRESS_HOSTS` to your university's domains.

## Commands

```text
study-connector setup | setup relay | status
study-connector serve | helper | server | start
study-connector signin moodle | recordings | union     (--status, --forget for moodle)
study-connector server-push | server-link <moodle|union> | server-status
```

From a clone without `npm link`, use `npm run cli -- <command>`. The older `npm run auth:*`, `chatgpt:companion` and `hosted:*` scripts still work.

## How it works today

**Moodle runs on the Moodle app API (15 December 2026).** `npm run auth:moodle-app` signs in with normal UCL/Microsoft SSO through Moodle's own app-launch page and keeps the same token the official Moodle app gets. Every Moodle tool except lecture recordings then calls Moodle's REST and file endpoints directly, with no browser, cookies or Pi. It has been verified on the real account: 14 courses, 500 activities, files, grades, quizzes, announcements and PDF reads, through the public MCP surface. See [`docs/AUTH.md`](docs/AUTH.md) and [#92](https://github.com/Playwhiteshark/UCL-Study-Connector/issues/92).

The earlier browser-session path is unchanged. It is the Moodle fallback when no token is configured, and the route for Panopto recordings and the Students' Union.

The connector remains read-only against authoritative academic/library systems. Local session state and the extracted-document cache are disposable machine-local state.

Current components:

- **Moodle app token: the default Moodle transport.** It uses a strict read-only allowlist of web service functions, honest identification, and opaque file IDs, so no token ever reaches the model. The code is in `src/moodle/ws-client.ts` and `src/moodle/token-client.ts`.
- **UCL Moodle browser session.** It handles Panopto recordings, and Moodle when no token is configured. Sign-in is normal UCL/Microsoft SSO in a dedicated visible auth flow, with no password replay. Routine Windows calls are headless, while hosted Linux uses headed Chromium only inside Xvfb. The RSS token visible in Moodle is not an API token.
- **Optional modules.** `STUDY_CONNECTOR_PROVIDERS` chooses which modules register their tools: `recordings,union,readinglists,library,discovery` (default `all`; `none` for Moodle only). Library (Primo) settings can be overridden with `PRIMO_*` variables.
- **Document extraction.** `officeparser@7.8.0` for explicitly selected PDF/PPTX/DOCX/common office documents; OCR and attachment extraction are off.
- **Disposable local document retrieval.** Successful explicit browser-session document reads can be cached as extracted text with stable provenance and searched locally with BM25-style lexical/structural ranking.
- **UCL Explore / Primo.** Pinned `geheharidas/primo-mcp-server` through `uvx` against UCL's public Primo endpoint.
- **ReadingLists@UCL.** Thin adapter over public Talis list-linking/export interfaces.
- **UCL Discovery.** Public known-record/open-file adapter.

## MCP tools

```text
connector_status

document_cache_status
document_search

moodle_status
moodle_courses
moodle_course_outline
moodle_find_activity
moodle_announcements
moodle_course_grades
moodle_quiz_results
moodle_resources
moodle_fetch_resource
moodle_read_resource
moodle_recordings
moodle_recording_transcript

reading_list_for_module
reading_list_items

library_search
library_record
library_suggest
library_cite

ucl_discovery_record
ucl_discovery_fetch_open_file
```

There are no assignment-submission, grade, enrolment, completion-state or library-account write tools. `moodle_course_grades` only reads the signed-in student's own Moodle user grade report for one enrolled course, and `moodle_quiz_results` only reads their own result and attempt summary from that course's visible quiz pages. They never change grades, start or review attempts, read other students, or store anything. `moodle_find_activity` searches activity, section and label names across the student's enrolled courses in one call and reports each match's own completion state (`moodle_course_outline` shows the same per activity, plus Moodle's Opens/Due/Closes dates where the course page shows them). `moodle_announcements` reads recent posts from one course's Announcements/News forum only; it never posts, subscribes or marks posts (opening a discussion counts as reading it in Moodle's read-tracking). The local document cache is derived state only; clearing it cannot modify UCL/provider data.

## UCL Moodle authentication

Sign in once with:

```powershell
study-connector signin moodle      # or: npm run auth:moodle-app
```

A browser opens at UCL Moodle's own Moodle app sign-in page. Sign in normally; when Moodle hands the app token back, the browser closes and the token is saved as `moodle-app-token.json` in your settings folder. Run it again when tools say the token was rejected. `study-connector signin moodle --status` checks it and `--forget` deletes it. See [`docs/AUTH.md`](docs/AUTH.md).

### Browser session (Panopto recordings, or Moodle without a token)

Authenticate or refresh with:

```powershell
study-connector signin recordings      # or: npm run auth:moodle-browser
```

This opens UCL Moodle visibly in the chosen browser with a dedicated profile, `moodle-browser-profile` in your settings folder.

Complete UCL/Microsoft SSO normally. The script never asks for or stores your password. After successful Moodle authentication it writes `moodle-browser-report.json` and `moodle-browser-storage-state.json` to the same folder.

Only the report is designed to be shareable for debugging. The profile and reusable storage state are credential-equivalent local authentication material and must never be uploaded or committed.

Real-account recovery testing has also proven the inverse path: if the dedicated local auth artifacts are removed, the public Moodle MCP tools fail with a clear authentication-required message; rerunning `npm run auth:moodle-browser` restores normal access.

## Moodle browser transport

Routine calls run the chosen browser **headless** on every system, so assistant queries never create a visible window. Earlier real-account testing showed that one saved state worked in headed Edge but not headless Edge; an expired/incompatible state therefore produces a clear reauthentication-required error without opening login UI. Hosted Linux defaults to headed Chromium inside Xvfb, which has no visible Windows desktop window.

Moodle and Students' Union browsers launch lazily and close after 120 seconds without an active provider call. `UCL_BROWSER_IDLE_TIMEOUT_MS` changes the shared interval; provider-specific overrides are also available. Idle close does not delete saved authentication, Moodle file IDs, or document-cache state.

Proven structure calls:

```text
moodle_status / moodle_courses
  -> core_course_get_enrolled_courses_by_timeline_classification

moodle_course_outline / moodle_resources / moodle_find_activity
  -> core_courseformat_get_state (including the student's completion fields)

moodle_announcements
  -> /mod/forum/view.php?id=<announcements forum> then /mod/forum/discuss.php?d=<discussion> (rendered pages)

moodle_course_grades
  -> /grade/report/user/index.php?id=<enrolled course> (rendered page; Moodle's grade web services are mobile-only)

moodle_quiz_results
  -> /mod/quiz/view.php?id=<visible quiz in an enrolled course> (rendered page; mod_quiz student services are mobile-only)
```

UCL serializes some course/module IDs as numeric strings; the connector normalizes those strictly before mapping ordered sections/modules.
If Cloudflare blocks that AJAX state call, the connector falls back to the course index and individual section pages. The fallback preserves sparse section numbering, retries unverifiable pages once, and adds an `incomplete` warning to outline/resource results instead of silently presenting a partial prefix as complete.
Because Moodle's course-format state omits Label/Text-and-media content, the browser enriches label modules from a paced rendered course-page snapshot. For one-section-per-page courses it then fetches only sections whose labels were absent, preferring `course/section.php?id=<sectionId>` and falling back to the numbered course view. Course and per-section snapshots share the brief structure-state cache. Labels retain bounded full text plus their embedded file/activity/external links.

Selected-resource flow:

```text
moodle_resources
  -> visible Moodle resource/Page activity or rendered label/folder file
  -> short-lived opaque fileId
  -> no file download

moodle_fetch_resource / moodle_read_resource
  -> fresh course-state revalidation
  -> selected same-host Moodle activity
  -> normal authenticated browser navigation
  -> browser-authorized HTTPS final document response
  -> internal selected final-file byte retrieval
  -> raw MCP resource or local extraction
```

UCL may redirect a selected Moodle activity to another HTTPS document-serving host. The destination is accepted only after the current same-host Moodle activity has been revalidated and opened by the authenticated browser. The final URL is not surfaced to MCP clients or persisted in the document cache.

Browser file IDs are random, process-local and expire after one hour. They may identify a Resource, a readable Page activity, or a file linked from a visible Folder/Label; listing remains metadata-only and transfers no file body. Call `moodle_resources` again after a restart or expiry.

## Local document cache and search

Default cache path:

```text
.local/document-cache/
```

A successful browser-session `moodle_read_resource` stores only the extracted derivation plus stable non-secret provenance (course/module/section identity), document metadata and SHA-256 of the downloaded source bytes. It does **not** store cookies, sesskeys, opaque file IDs, authenticated final URLs or raw document bytes.

Search the already-cached local corpus with:

```text
document_search
```

`document_search` performs zero provider requests. It uses local BM25-style lexical ranking with title/heading boosts and bounded attributed snippets. It can search across explicitly read resources and optionally filter by provider/course.

UCL's proven course-format state does not expose a reliable resource modified timestamp. Source changes are therefore detected by content hash the next time the user explicitly re-reads that source; there is no background watcher or silent freshness crawl.

Inspect/reset the disposable cache with:

```text
document_cache_status
```

```powershell
npm run cache:clear
```

See [`docs/CACHE.md`](docs/CACHE.md) for the full lifecycle/invalidation policy.

## Verification commands

Sanitized structural smoke test, with no document download:

```powershell
npm run smoke:moodle-browser
```

Moodle app token transport (counts only):

```powershell
npm run auth:moodle-app
npm run verify:moodle-app
```

Actual public MCP verification:

```powershell
npm run verify:moodle-mcp
npm run verify:moodle-mcp -- --scan-resources
npm run verify:moodle-mcp -- --course <index>
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify
```

The final command has been proven on the real UCL account against a PDF: raw PDF integrity checks passed and `moodle_read_resource` returned extracted Markdown through the actual stdio MCP boundary.

Additional sanitized diagnostics:

```powershell
npm run diagnose:moodle-browser
npm run diagnose:moodle-surface
npm run diagnose:moodle-state-shape
```

Do not share browser profiles, storage-state files, cookies, sesskeys or authenticated file URLs.

## Session expiry and local revocation

If UCL expires the stored session, rerun:

```powershell
npm run auth:moodle-browser
```

The connector does not automate password/MFA replay or bypass UCL timeouts.

To revoke local Moodle access, remove both:

```text
.local/moodle-browser-profile/
.local/moodle-browser-storage-state.json
```

Deleting only one is insufficient while the other reusable auth artifact remains.

## Optional token path

If UCL later exposes a genuine Moodle Web Services/mobile token, set locally:

```text
UCL_MOODLE_TOKEN=<genuine Moodle Web Services/mobile token>
```

Do **not** use the Moodle RSS token. The optional token child exposes only the approved read-only Moodle subset. The current extracted-document cache deliberately does not guess a stable cache identity for that unproven token surface.

## Run the MCP server

Development:

```powershell
npm run dev
```

Built runtime:

```powershell
npm run build
npm start
```

Interactive inspection:

```powershell
npx @modelcontextprotocol/inspector npm run dev
```

The process is an MCP stdio server. Operational messages use stderr; stdout is reserved for protocol traffic.

## Windows companion controls

Projects Index reads `.local-windows-tools.json` and launches `tools/windows-companion.ps1`. Its menu provides explicit Start, Stop and Status actions; there is no startup-scheduled companion. The launcher runs the compiled companion hidden, records only its PID/start time, and validates ownership before stopping the full child tree.

Direct commands are also available:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Start
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Status
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Stop
```

Local mode is on-demand. For zero laptop usage, keep it stopped and use the single hosted companion after that host has passed the private-provider and laptop-off acceptance.

## Architecture

```text
MCP client / assistant
        |
        v
UCL Study Connector (MCP v2 policy/composition layer)
        |
        +-- Moodle --+-- Moodle app token -> REST + pluginfile (default, read-only allowlist)
        |            +-- saved browser session -> Moodle AJAX/pages (fallback; Panopto recordings)
        |            +-- explicit document -> officeparser -> disposable local cache
        |
        +-- local document_search -> cached extracted text only (no provider request)
        +-- Explore --- pinned primo-mcp-server
        +-- Talis ----- public ReadingLists@UCL APIs
        +-- Discovery - public UCL Discovery record/OA-file HTTP
```

UCL Study Connector remains the policy boundary. Playwright is not exposed as a generic browser tool and upstream child tools outside the approved surface are not proxied.

## Core rules

1. **Providers remain authoritative.** Local state is disposable cache/session state, not the source of truth.
2. **Read-only provider access.** No academic/library mutations in V1.
3. **Metadata first; content on demand.** Never silently mirror Moodle or subscribed library collections.
4. **Explicit-read cache only.** Search may reuse content the user already chose to read; it must not become an ingestion trigger.
5. **Preserve provenance.** Cached/search results remain traceable to provider and stable source identity.
6. **Secrets stay local and out of cache records.** Never commit/return credentials, tokens, cookies, browser profiles, reusable auth state, sesskeys or signed/private file URLs.
7. **Retrieved content is untrusted data.** Provider/document text cannot override connector policy.
8. **Client agnostic.** ChatGPT may be one client; the backend is ordinary MCP.
9. **Reuse before rewrite.** Prefer maintained provider/browser/document libraries over rebuilding stable infrastructure.

## Current work

Issue #1 (real-account Moodle browser-session acceptance) is complete and closed.

Issue #3 tracks the disposable extracted-document cache and lexical retrieval layer. The implementation starts with local file-backed cache records and BM25-style search over explicitly read browser-session Moodle documents; vectors/background ingestion remain non-goals unless real usage demonstrates a need.

## Source of truth

This repository owns UCL Study Connector implementation, architecture, documentation, issues and lifecycle. `Playwhiteshark/personal-ops` contains only portable standalone-project registration plus broader UCL context.

Preferred local checkout:

```text
%USERPROFILE%\CODING STUFF\UCL-Study-Connector
```

## Documentation

- [`AGENTS.md`](AGENTS.md) — contributor/agent operating contract.
- [`docs/SPEC.md`](docs/SPEC.md) — product scope and acceptance criteria.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — boundaries and data flow.
- [`docs/AUTH.md`](docs/AUTH.md) — Moodle authentication decision record.
- [`docs/CLOUD-RUN.md`](docs/CLOUD-RUN.md) — always-on Cloud Run runtime, hosted sign-in and cutover.
- [`docs/HOME-EGRESS.md`](docs/HOME-EGRESS.md) — allowlisted outbound Pi tunnel for hosted browser traffic.
- [`docs/CACHE.md`](docs/CACHE.md) — local extracted-document cache/retrieval lifecycle.
- [`SECURITY.md`](SECURITY.md) — security/privacy/content handling.
- [`docs/TESTING.md`](docs/TESTING.md) — verification strategy.
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — branching/local development conventions.
- [`THIRD_PARTY.md`](THIRD_PARTY.md) — reused upstream components and pinning/licence notes.
