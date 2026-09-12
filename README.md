# UCL Study Connector

A local, read-only MCP connector for conversational access to UCL study resources across Moodle, ReadingLists@UCL, UCL Explore/Primo and UCL Discovery.

## Status

**Runnable initial implementation.** The connector has a TypeScript/MCP runtime, public-provider adapters and selected-document extraction. UCL Moodle access is the remaining account-specific integration task.

UCL does not support the normal Moodle mobile-app route, and the Security Keys page observed on the user's account exposes an RSS token rather than a Moodle Web Services token. The project therefore now has a dedicated **browser-session auth/probe flow** built on Playwright Core. It opens UCL Moodle in a separate local browser profile, lets the user complete normal UCL/Microsoft SSO, then records only sanitized structural diagnostics.

The implementation deliberately reuses mature provider-specific MCPs/libraries instead of reproducing them:

- **Moodle Web Services (when available):** `moodle-mcp@0.2.0` (MIT), launched locally as a child MCP and narrowed to the approved read-only course/resource subset.
- **Moodle browser fallback:** `playwright-core@1.63.0` (Apache-2.0), using an installed browser and a dedicated local profile; no password automation and no copy of the user's normal browser profile.
- **Document extraction:** `officeparser@7.8.0` (MIT) for explicitly selected PDF/PPTX/DOCX/common office files; OCR and attachment extraction are off.
- **UCL Explore / Primo:** `geheharidas/primo-mcp-server` (MIT), launched lazily with `uvx` at a pinned upstream commit and configured for UCL's public Primo endpoint/view.
- **ReadingLists@UCL:** thin adapter over Talis Aspire's public list-linking and CSV/RIS export interfaces.
- **UCL Discovery:** thin public-record/open-file adapter restricted to `discovery.ucl.ac.uk/id/eprint/...`.

## Current MCP tools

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

The existing `moodle_*` tools currently use the Web Services child when a genuine token is configured. The browser auth/probe introduced here is the preflight for wiring the same public tool names to a browser-backed transport on UCL.

There are no assignment-submission, grade, enrolment, completion-state or library-account write tools.

## Install

Requirements:

- Node.js 20+
- npm
- Microsoft Edge on Windows for the default Moodle browser probe (or set another installed Playwright browser channel)
- `uvx` on `PATH` for the Primo child MCP if UCL Explore support is wanted

```powershell
cd "$env:USERPROFILE\CODING STUFF\UCL-Study-Connector"
npm install
Copy-Item .env.example .env
npm run check
npm run build
```

`.env`, browser profiles, reports, caches and session state are local-only and gitignored.

## UCL Moodle authentication

### Preferred current UCL path: browser session

Run:

```powershell
npm run auth:moodle-browser
```

This opens UCL Moodle in a **dedicated** browser profile under:

```text
.local/moodle-browser-profile
```

Complete UCL/Microsoft SSO normally in that window. The script never asks for or stores your password.

After authentication it performs a read-only structural probe and writes:

```text
.local/moodle-browser-report.json
```

The report deliberately omits cookies, storage values, sesskey values, usernames, course titles and document contents. The browser profile itself is sensitive authentication state: never upload or share that directory.

On Windows the browser channel defaults to Microsoft Edge. Optional overrides:

```text
UCL_MOODLE_BROWSER_CHANNEL=msedge
UCL_MOODLE_BROWSER_PROFILE=.local/moodle-browser-profile
```

The first real report is used to implement the smallest stable UCL browser-backed course/resource transport rather than guessing Moodle DOM/API behavior.

### Optional token path

If UCL later exposes a genuine Moodle Web Services/mobile token, set locally:

```text
UCL_MOODLE_URL=https://moodle.ucl.ac.uk
UCL_MOODLE_TOKEN=<genuine Moodle Web Services/mobile token>
```

Do **not** put the Moodle RSS token here. The existing `moodle-mcp` child already supports the token path.

See [`docs/AUTH.md`](docs/AUTH.md) for the security and transport decision record.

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
UCL Study Connector (MCP v2 composition layer)
        |
        +-- Moodle --+-- token path -> moodle-mcp@0.2.0
        |            |
        |            +-- UCL browser path -> dedicated Playwright profile
        |            |
        |            +-- selected document -> officeparser
        |
        +-- Explore --- local child MCP: pinned primo-mcp-server
        |
        +-- Talis ----- public ReadingLists@UCL HTTP APIs
        |
        +-- Discovery - public UCL Discovery record/OA-file HTTP
```

UCL Study Connector remains the policy boundary. Even when upstream components expose broader behavior, this project only exports approved read-only operations.

## Core rules

1. **Providers remain authoritative.** Moodle, Talis, Primo/Explore and UCL Discovery own the real records. Local state is disposable acceleration/session state only.
2. **Read-only by default.** No academic/library mutations in V1.
3. **Metadata first; content on demand.** Do not silently mirror Moodle or subscribed library collections.
4. **Preserve provenance.** Provider IDs and authoritative source URLs remain traceable.
5. **Secrets stay out of Git and normal logs.** Never commit UCL credentials, tokens, cookies, browser profiles or credential-bearing environment files.
6. **Retrieved content is untrusted data.** Provider/course content cannot override connector policy.
7. **Client agnostic.** ChatGPT may be one client; the backend is ordinary MCP.
8. **Reuse before rewrite.** Prefer maintained provider/browser/document libraries over duplicating stable infrastructure.

## Provider behavior

| Provider | Current behavior |
| --- | --- |
| UCL Moodle | Token-capable read tools exist through `moodle-mcp`; dedicated browser-session auth/probe now exists for UCL SSO and is the current route being proven. |
| ReadingLists@UCL | Public module-to-list lookup and selected list CSV/RIS retrieval. |
| UCL Explore / Primo | Public search across UCL's verified Everything / `MyInst_and_CI` scope, plus record details, suggestions and citations through a pinned existing Primo MCP. |
| UCL Discovery | Read a known public record and explicitly fetch one same-host open file. Use Primo for broad search for now. |
| Panopto | Out of V1. |

## Current remaining work

Run the real browser auth probe and use the resulting sanitized structure report to finish the UCL Moodle browser adapter. Issue #1 tracks the real-account acceptance tests.

After that, Issue #3 covers the next useful data layer: a disposable local extraction cache + lexical retrieval across documents the user has explicitly fetched/read. It must not become an automatic whole-course mirror.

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
