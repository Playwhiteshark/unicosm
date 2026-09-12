# Architecture

UCL Study Connector is a **thin local MCP composition layer**. The parent runtime owns the UCL-specific tool surface, security policy and provider routing; mature provider-specific MCPs/libraries are reused when that is safer and simpler than duplicating them.

## Runtime choice

The implementation is Node.js 20+ / TypeScript using the MCP TypeScript SDK v2.

Why:

- the strongest reusable Moodle Web Services implementation found is already a TypeScript MCP package;
- Playwright gives us a standard local browser/session primitive for UCL's SSO-only reality without inventing credential automation;
- MCP v2 can act as the parent while talking to older/legacy-protocol child MCPs;
- stdio keeps authentication and provider access local;
- the parent can expose a much narrower read-only surface than each upstream component.

The Primo child is Python and is launched through `uvx`; provider implementation language is not part of the public contract.

## Current process topology

```text
MCP client / assistant
        |
        | stdio
        v
UCL Study Connector
(TypeScript, MCP v2)
        |
        +-- Moodle -------------------------------------------+
        |                                                     |
        |   token transport (when genuine token exists)       |
        |      -> moodle-mcp@0.2.0 child MCP                  |
        |                                                     |
        |   UCL browser-session transport                     |
        |      -> dedicated Playwright persistent profile     |
        |      -> user performs normal UCL/Microsoft SSO      |
        |                                                     |
        |   selected supported file -> officeparser           |
        |                                                     |
        +-- UCL Explore / Primo -> pinned primo-mcp-server ---+
        |
        +-- ReadingLists@UCL -> public Talis HTTP
        |
        +-- UCL Discovery -> public same-host record/file HTTP
```

The two Moodle transports are implementation choices behind the same provider boundary. Clients should not need different tool names depending on how UCL authentication is achieved.

## Parent MCP boundary

The parent is the policy boundary. It deliberately does **not** proxy arbitrary child/browser functionality.

Public tools:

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

The upstream Moodle server has additional assignment, grade, calendar, quiz, forum and notification functions. Their presence upstream does not make them part of UCL Study Connector. Likewise, Playwright is never exposed as a generic browser-automation tool through this server.

## Moodle transport boundary

### Token/Web Services transport

When `UCL_MOODLE_TOKEN` is present, `MoodleProvider` launches installed `moodle-mcp@0.2.0` using the current Node executable.

Mapping:

```text
moodle_status          -> moodle_get_site_info
moodle_courses         -> moodle_list_courses
moodle_course_outline  -> moodle_get_course
moodle_resources       -> moodle_list_resources
moodle_fetch_resource  -> moodle_download_file
moodle_read_resource   -> moodle_download_file -> local officeparser extraction
```

This reuses upstream Moodle API/file authorization logic and opaque file IDs while preventing accidental exposure of its broader tool surface.

The RSS token observed in UCL Moodle is not accepted as a special case.

### UCL browser-session transport

UCL does not support the normal Moodle mobile-app route, so a local browser-session transport is the current preferred UCL path when no genuine Web Services token is available.

The first implementation stage is `src/auth/moodle-browser.ts`, invoked by:

```powershell
npm run auth:moodle-browser
```

It uses `playwright-core` with a **dedicated** persistent profile under ignored `.local/` state. On Windows it defaults to the installed Microsoft Edge channel. The user completes UCL/Microsoft SSO manually in the visible browser.

The auth/probe stage intentionally does not yet implement the provider tools. It first measures the real UCL structure without guessing:

- authenticated-state signals;
- stable `/course/view.php?id=...` course links;
- section/activity counts on one course;
- observed `/mod/<type>/...` activity types;
- presence of direct `pluginfile.php` links;
- high-level REST endpoint response classification.

The resulting `.local/moodle-browser-report.json` omits cookies, storage values, sesskey values, user identity, course titles/IDs and document contents. The browser profile itself is credential-equivalent local state and must never leave the machine.

After the first real report, the smallest stable browser-backed read adapter should implement the existing `moodle_*` tool contract. Prefer stable Moodle IDs/URLs and browser-visible request interfaces over theme-specific selectors where possible.

Browser transport invariants:

- no UCL password capture/replay;
- no reading/copying the user's normal Brave profile;
- no generic browser tool exposed through MCP;
- authenticated requests restricted to expected Moodle hosts/paths;
- explicit selected-resource fetch only;
- session expiry reported as authentication-required;
- provider provenance preserved;
- deleting the dedicated profile revokes local browser-session access.

See `docs/AUTH.md`.

## Selected-document extraction

`src/documents/extract.ts` makes an explicitly selected course document usable without implementing format parsers here.

```text
selected Moodle resource
 -> transport authorizes/fetches bytes
 -> text content: pass through
 -> binary content: enforce 30 MB extraction limit
 -> officeparser in memory
 -> Markdown or plain text
 -> enforce 750,000-character client-output limit
```

Initial supported binary types include PDF, PPTX, DOCX, XLSX, OpenDocument formats, RTF and EPUB when supported by `officeparser`.

Defaults are conservative: no OCR, no attachment/image extraction, no raw XML retention, no lecture-file writes into source, and unsupported formats fail clearly rather than being guessed at.

## Primo boundary

`PrimoProvider` launches `geheharidas/primo-mcp-server` through `uvx` at the exact upstream commit recorded in `THIRD_PARTY.md`.

Verified UCL public configuration:

```text
base URL: https://ucl.primo.exlibrisgroup.com/primaws/rest/pub
view:     44UCL_INST:UCL_VU2
tab:      Everything
scope:    MyInst_and_CI
```

No UCL user credential is passed to the Primo child.

## ReadingLists boundary

The Talis Aspire public surface needed here is small enough that another MCP process would add complexity rather than remove it. The adapter uses public module-to-list linking plus selected-list CSV/RIS export and restricts export URLs to the configured ReadingLists host.

## UCL Discovery boundary

Broad scholarly discovery starts with `library_search` through Primo. The Discovery adapter handles a known public repository record and explicitly selected same-host open file. It does not expose arbitrary URL fetching.

## Child MCP bridge

`src/mcp/child.ts` owns generic child-process MCP composition:

```text
lazy connect
 -> safe inherited environment + provider-specific values
 -> MCP tools/list / tools/call
 -> shared connection reuse
 -> clean close on shutdown
```

Provider adapters own the names/arguments that may cross that boundary. There is intentionally no generic `call_child_tool(name, args)` public tool.

## Authentication and secrets

Current state:

- Moodle: token transport implemented; UCL browser-session auth/probe implemented; browser-backed provider reads pending the first real UCL report.
- Talis: public.
- Primo: public discovery endpoint.
- UCL Discovery: public record/OA-file access.

Secrets/session material stay in local `.env` or gitignored browser state and are never returned by `connector_status` or normal logs.

## Metadata versus content

The connector explicitly distinguishes discovery from content fetch/extraction:

- Moodle course/resource enumeration is metadata/read structure;
- `moodle_fetch_resource` fetches one selected raw resource;
- `moodle_read_resource` extracts one selected supported resource;
- library search/records remain discovery metadata rather than bulk full text;
- ReadingLists and Discovery fetch only explicitly selected lists/files.

This keeps network scope and licensing behavior visible rather than silently ingesting everything.

## Next data layer: cache and retrieval

After real-account Moodle verification, add only a disposable cache over resources the user explicitly fetched/read:

```text
selected/fetched provider resource
 -> source identity + modified metadata
 -> extracted structural content
 -> content hash
 -> disposable local cache
 -> lexical search/retrieval first
 -> MCP result with provenance
```

Do not add vector infrastructure until lexical/structural retrieval demonstrates a real gap, and do not bulk-fetch whole courses to populate the cache.

## Errors

Public tool failures should distinguish at least authentication required/expired, provider unavailable, not found, safety-rejected URL/file, unsupported/oversized content, extraction failure and child/browser launch failure.

## Repository shape

```text
src/
├── index.ts
├── config.ts
├── auth/
│   └── moodle-browser.ts
├── documents/
│   └── extract.ts
├── mcp/
│   └── child.ts
└── providers/
    ├── moodle.ts
    ├── primo.ts
    ├── talis.ts
    └── discovery.ts

tests/
├── extract.test.ts
└── urls.test.ts
```

Add cache/retrieval/shared-model modules only when implementing that functionality, not as empty architectural ceremony.
