# Architecture

UCL Study Connector is a **thin local MCP composition and policy layer**. Provider systems remain authoritative; the parent runtime owns the approved tool surface, routing, security boundaries and provenance.

## Runtime

- Node.js 20+
- TypeScript
- MCP TypeScript SDK v2
- stdio parent server
- provider-specific child processes/libraries where reuse is stronger than custom code

The design is intentionally mixed-language where useful: the Primo child is Python through `uvx`, while Moodle/browser/document handling is local Node/TypeScript.

## Process topology

```text
MCP client / assistant
        |
        | stdio
        v
UCL Study Connector
(TypeScript, MCP v2)
        |
        +-- Moodle ---------------------------------------------+
        |                                                       |
        |   preferred UCL transport                             |
        |      dedicated Playwright persistent profile          |
        |      normal UCL/Microsoft SSO                         |
        |      Moodle browser AJAX service                      |
        |                                                       |
        |   optional token transport                            |
        |      moodle-mcp@0.2.0 child MCP                       |
        |                                                       |
        |   selected supported document -> officeparser         |
        |                                                       |
        +-- UCL Explore / Primo -> pinned primo-mcp-server -----+
        +-- ReadingLists@UCL -> public Talis HTTP
        +-- UCL Discovery -> public same-host record/file HTTP
```

The two Moodle transports implement the same public contract. Clients do not receive different tool names based on authentication mechanism.

## Public MCP boundary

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

No generic browser automation tool or generic child-MCP proxy is exposed.

## Moodle provider routing

`MoodleProvider` chooses transport as follows:

1. if a genuine `UCL_MOODLE_TOKEN` is configured, use the existing `moodle-mcp` child;
2. otherwise, if the dedicated browser profile exists, use `BrowserMoodleClient`;
3. otherwise return an authentication/setup error that points to `npm run auth:moodle-browser`.

This keeps the token implementation intact while making the proven UCL browser session the practical default.

## Browser-session transport

`src/moodle/browser-client.ts` launches the dedicated profile lazily and keeps the context alive for the connector process. Normal operations are headless; interactive SSO is performed separately by `src/auth/moodle-browser.ts`.

The browser client navigates to `/my/courses.php` to verify that the stored session is still authenticated, then executes Moodle's own authenticated AJAX interface from page context:

```text
core_webservice_get_site_info
  -> moodle_status

core_course_get_enrolled_courses_by_timeline_classification
  -> moodle_courses

core_course_get_contents
  -> moodle_course_outline
  -> moodle_resources
  -> resource revalidation before download
```

The Moodle `sesskey` never leaves the browser page context. It is used only to call `/lib/ajax/service.php` and is never logged or returned through MCP.

The real UCL auth probe has confirmed a valid browser session, a present Moodle sesskey, enrolled course visibility and an existing REST endpoint that rejects tokenless Web Services calls.

## Browser file IDs and downloads

`core_course_get_contents` can expose internal file URLs. Those URLs are never returned directly by the browser-backed public tools.

Instead:

```text
course contents
 -> visible file metadata
 -> random process-local fileId (1 hour TTL)
 -> MCP client selects fileId
 -> re-query course contents
 -> verify course/module/path/name/size identity
 -> use current same-host file URL internally
 -> strip token query value if present
 -> browser-context authenticated GET
 -> raw MCP resource OR local document extraction
```

Properties:

- file IDs are opaque UUIDs, not encoded URLs;
- IDs expire after one hour and do not survive process restart;
- a stale/removed/hidden file fails instead of using an old URL;
- authenticated requests must remain HTTPS on the configured Moodle host;
- raw downloads are capped at 50 MB;
- document extraction retains its separate 30 MB limit.

For Web Services URLs under `/webservice/pluginfile.php`, the browser transport prefers the corresponding normal-session `/pluginfile.php` path and only falls back to the original same-host URL.

## Token/Web Services transport

When a genuine token is explicitly configured, `moodle-mcp@0.2.0` is launched locally with the current Node executable.

```text
moodle_status          -> moodle_get_site_info
moodle_courses         -> moodle_list_courses
moodle_course_outline  -> moodle_get_course
moodle_resources       -> moodle_list_resources
moodle_fetch_resource  -> moodle_download_file
moodle_read_resource   -> moodle_download_file -> officeparser
```

The upstream package's broader assignment/grade/calendar/forum/etc. surface remains hidden.

The RSS token visible in UCL Moodle is never accepted as a substitute.

## Interactive browser authentication

`npm run auth:moodle-browser` uses the same dedicated profile in a visible installed browser. The user completes UCL/Microsoft SSO manually; no username/password replay is implemented.

The generated `.local/moodle-browser-report.json` is sanitized. The profile directory itself is credential-equivalent local state and remains gitignored.

`npm run smoke:moodle-browser` exercises site info, course listing, one outline and one resource listing through the real browser transport without downloading any resource and prints only sanitized counts.

## Selected-document extraction

`src/documents/extract.ts` converts one explicitly selected course document into model-friendly text.

```text
selected Moodle resource
 -> authorized transport fetch
 -> text content: pass through
 -> binary content: enforce 30 MB extraction limit
 -> officeparser in memory
 -> Markdown or plain text
 -> enforce 750,000-character client-output limit
```

Supported initial formats include PDF, PPTX, DOCX, XLSX, OpenDocument, RTF and EPUB where supported by `officeparser`.

OCR, attachment extraction, slide-master output and raw XML retention are disabled.

## Primo boundary

`PrimoProvider` launches `geheharidas/primo-mcp-server` through `uvx` at the exact commit recorded in `THIRD_PARTY.md`.

Verified public UCL configuration:

```text
base URL: https://ucl.primo.exlibrisgroup.com/primaws/rest/pub
view:     44UCL_INST:UCL_VU2
tab:      Everything
scope:    MyInst_and_CI
```

No UCL user credential is supplied.

## ReadingLists boundary

The adapter uses public Talis Aspire module-to-list linking and selected-list CSV/RIS export. Export URLs are restricted to the configured ReadingLists host.

## UCL Discovery boundary

Broad scholarly discovery starts with Primo. The Discovery adapter handles a known public repository record and one explicitly selected same-host OA file; it is not a generic URL fetcher.

## Child MCP bridge

`src/mcp/child.ts` provides lazy child-process composition:

```text
lazy connect
 -> conservative inherited environment + provider-specific values
 -> MCP tools/call
 -> connection reuse
 -> clean close
```

Provider adapters own which child methods can cross the boundary.

## Authentication and secret classes

- `.env`: local token/config values only; gitignored.
- `.local/moodle-browser-profile`: credential-equivalent browser session; gitignored and never shareable.
- `.local/moodle-browser-report.json`: intentionally sanitized diagnostics.
- Moodle sesskey: browser-memory/page-context only; never returned.
- opaque browser fileId: short-lived non-secret capability handle inside one connector process.

Deleting the browser profile revokes local connector session access. Session expiry is surfaced as authentication-required, not as an empty course list.

## Metadata versus content

Discovery/structure and content fetch remain separate:

- course/resource tools enumerate metadata first;
- only `moodle_fetch_resource` / `moodle_read_resource` fetch selected Moodle content;
- library providers do not bulk-download subscribed full text;
- ReadingLists and Discovery fetch only explicit selections.

## Next data layer

After real-account end-to-end Moodle tool verification, Issue #3 adds a disposable cache only over explicitly fetched/read resources:

```text
selected provider resource
 -> source identity + modified metadata
 -> extracted content + content hash
 -> disposable local cache
 -> lexical/structural search first
 -> attributed MCP result
```

No whole-course auto-fetch and no vector infrastructure by default.

## Repository shape

```text
src/
├── index.ts
├── config.ts
├── auth/
│   ├── moodle-browser.ts
│   └── moodle-browser-smoke.ts
├── moodle/
│   └── browser-client.ts
├── documents/
│   └── extract.ts
├── mcp/
│   └── child.ts
└── providers/
    ├── moodle.ts
    ├── primo.ts
    ├── talis.ts
    └── discovery.ts
```
