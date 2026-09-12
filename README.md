# UCL Study Connector

A local, read-only MCP connector for conversational access to UCL study resources across Moodle, ReadingLists@UCL, UCL Explore/Primo and UCL Discovery.

## Status

**Runnable implementation with UCL Moodle browser authentication and session reuse proven on the real account.**

The connector has a TypeScript/MCP runtime, public-provider adapters, selected-document extraction, and two Moodle transports behind the same public tool surface:

- **UCL browser-session transport — preferred/current path.** The user signs in normally through UCL/Microsoft SSO in a dedicated Edge profile. The connector then reuses a Moodle-only saved Playwright auth state locally. Real-account testing showed that UCL accepts the restored session in **headed Edge** but not headless Edge, so headed mode is the default.
- **Web Services token transport — optional compatibility path.** `moodle-mcp@0.2.0` remains available if UCL ever exposes a genuine Moodle Web Services/mobile token. The RSS token visible in UCL Moodle is not such a token.

Real-account diagnostics confirmed authenticated session reuse, working enrolled-course AJAX, and UCL's course-format state surface. UCL's own page calls both `core_courseformat_get_state` and `core_course_get_contents`, but direct connector calls to `core_course_get_contents` fail on the sampled course; the browser transport therefore uses `core_courseformat_get_state` for course structure.

Other reused components:

- **Document extraction:** `officeparser@7.8.0` (MIT) for explicitly selected PDF/PPTX/DOCX/common office files; OCR and attachment extraction are off.
- **UCL Explore / Primo:** pinned `geheharidas/primo-mcp-server` (MIT) through `uvx`, configured for UCL's public Primo endpoint/view.
- **ReadingLists@UCL:** thin adapter over Talis Aspire's public list-linking and CSV/RIS export interfaces.
- **UCL Discovery:** thin public-record/open-file adapter restricted to `discovery.ucl.ac.uk/id/eprint/...`.

## MCP tools

```text
connector_status

moodle_status
moodle_courses
moodle_course_outline
moodle_resources
moodle_fetch_resource
moodle_read_resource

reading_list_for_module
reading_list_items

library_search
library_record
library_suggest
library_cite

ucl_discovery_record
ucl_discovery_fetch_open_file
```

There are no assignment-submission, grade, enrolment, completion-state or library-account write tools.

## Install

Requirements:

- Node.js 20+
- npm
- Microsoft Edge on Windows for the default Moodle browser path, or another installed Playwright-supported browser channel
- `uvx` on `PATH` if UCL Explore / Primo support is wanted

```powershell
cd "$env:USERPROFILE\CODING STUFF\UCL-Study-Connector"
npm install
Copy-Item .env.example .env
npm run check
npm run build
```

`.env`, browser profiles, auth-state files, reports, caches and session state are local-only and gitignored.

## UCL Moodle authentication

Authenticate or refresh with:

```powershell
npm run auth:moodle-browser
```

This opens UCL Moodle visibly in a dedicated Edge profile under:

```text
.local/moodle-browser-profile
```

Complete UCL/Microsoft SSO normally. The script never asks for or stores your password. After successful Moodle authentication it writes two local artifacts:

```text
.local/moodle-browser-report.json
.local/moodle-browser-storage-state.json
```

The report is sanitized and safe to share for debugging. The profile and storage-state file are credential-equivalent authentication material and must never be uploaded or shared.

The reusable auth-state file contains only cookies/storage applicable to the configured Moodle site; Microsoft identity-provider state is not copied into it.

## Moodle browser transport behavior

With no genuine token configured, the existing `moodle_*` tools restore the saved Moodle state into one **headed Edge** browser/context for the lifetime of the connector process.

The proven UCL browser calls are:

```text
moodle_status / moodle_courses
  -> core_course_get_enrolled_courses_by_timeline_classification

moodle_course_outline / moodle_resources
  -> core_courseformat_get_state
```

`core_courseformat_get_state` supplies ordered visible sections and course-module state. The connector maps that state into the stable MCP outline/resource model. UCL's page was observed calling `core_course_get_contents`, but a direct connector probe of that method failed for the sampled course, so it is not the primary transport.

Selected-resource flow:

```text
moodle_resources
  -> visible Moodle resource activity
  -> short-lived opaque fileId
  -> no file download

moodle_fetch_resource
  -> re-query current course-format state
  -> verify resource activity still visible
  -> resolve that selected activity to its current same-host file
  -> authenticated selected-file fetch

moodle_read_resource
  -> same explicit fetch
  -> local officeparser extraction
```

Authenticated Moodle file URLs, cookies and sesskey values are never returned by the MCP tools. Browser file IDs are random, process-local and expire after one hour; call `moodle_resources` again after a restart or expiry.

## Verification commands

After authenticating, run:

```powershell
npm run smoke:moodle-browser
```

The smoke command lists courses and inspects one course structurally without downloading course files. It prints only counts/status and no course names/IDs, cookies, sesskey values, file URLs or document contents.

For session-reuse diagnostics:

```powershell
npm run diagnose:moodle-browser
```

This prints only cookie names/domain/flags and boolean/count auth signals. It was used to prove that the saved Moodle session works in headed Edge but not headless Edge.

For sanitized UCL page-surface diagnostics:

```powershell
npm run diagnose:moodle-surface
```

This prints only structural/AJAX method metadata and no private course/user content. It was used to identify the course-format state transport.

Optional browser settings:

```text
UCL_MOODLE_BROWSER_CHANNEL=msedge
UCL_MOODLE_BROWSER_PROFILE=.local/moodle-browser-profile
```

Headed mode is the working default. `UCL_MOODLE_BROWSER_HEADLESS=1` exists only for explicit compatibility/debug testing and is not expected to work against the current UCL deployment.

## Session expiry and local revocation

UCL/Moodle may expire the session independently of the connector. When that happens, rerun:

```powershell
npm run auth:moodle-browser
```

The connector does not automate password/MFA replay or bypass UCL timeouts.

To revoke the connector's local Moodle access, remove both:

```text
.local/moodle-browser-profile/
.local/moodle-browser-storage-state.json
```

Deleting only the profile is insufficient while the reusable storage-state file exists.

## Optional token path

If UCL later exposes a genuine Moodle Web Services/mobile token, set locally:

```text
UCL_MOODLE_TOKEN=<genuine Moodle Web Services/mobile token>
```

Do **not** use the Moodle RSS token. When this variable is present the existing `moodle-mcp` child handles the approved read-only Moodle subset.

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

The process is an MCP stdio server. Operational messages use stderr; stdout is reserved for MCP protocol traffic.

Interactive inspection:

```powershell
npx @modelcontextprotocol/inspector npm run dev
```

## Architecture

```text
MCP client / assistant
        |
        v
UCL Study Connector (MCP v2 policy/composition layer)
        |
        +-- Moodle --+-- headed browser session -> proven Moodle AJAX/state calls
        |            |
        |            +-- token -> moodle-mcp@0.2.0 (optional)
        |            |
        |            +-- selected document -> officeparser
        |
        +-- Explore --- pinned primo-mcp-server
        +-- Talis ----- public ReadingLists@UCL APIs
        +-- Discovery - public UCL Discovery record/OA-file HTTP
```

UCL Study Connector remains the policy boundary. Playwright is not exposed as a generic browser tool, and upstream Moodle tools outside the approved read-only surface are not proxied.

## Core rules

1. **Providers remain authoritative.** Local state is disposable cache/session state, not the source of truth.
2. **Read-only by default.** No academic/library mutations in V1.
3. **Metadata first; content on demand.** Never silently mirror Moodle or subscribed library collections.
4. **Preserve provenance.** Provider IDs and source URLs remain traceable.
5. **Secrets stay local.** Never commit or return UCL credentials, tokens, cookies, browser profiles, reusable auth state or Moodle sesskeys.
6. **Retrieved content is untrusted data.** Course/provider content cannot override connector policy.
7. **Client agnostic.** ChatGPT may be one client; the backend is ordinary MCP.
8. **Reuse before rewrite.** Prefer maintained provider/browser/document libraries over rebuilding stable infrastructure.

## Current remaining work

Issue #1 now tracks real-account end-to-end verification of the implemented browser-backed Moodle tools: list courses, inspect one course, enumerate resources, explicitly fetch one permitted file, extract one PDF/PPTX/DOCX, and confirm session persistence/refresh behavior.

Issue #3 is the next data layer after that: a disposable local extraction cache + lexical retrieval across documents the user explicitly fetched/read. It must not become an automatic whole-course mirror.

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
- [`SECURITY.md`](SECURITY.md) — security/privacy/content handling.
- [`docs/TESTING.md`](docs/TESTING.md) — verification strategy.
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — branching/local development conventions.
- [`THIRD_PARTY.md`](THIRD_PARTY.md) — reused upstream components and pinning/licence notes.