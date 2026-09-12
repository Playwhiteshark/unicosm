# Architecture

UCL Study Connector is a **thin local MCP composition layer**. The parent runtime owns the UCL-specific tool surface, security policy and provider routing; mature provider-specific MCPs/libraries are reused when that is safer and simpler than duplicating them.

## Runtime choice

The initial implementation is Node.js 20+ / TypeScript using the MCP TypeScript SDK v2.

Why:

- the strongest reusable Moodle implementation found is already a TypeScript MCP package;
- MCP v2 can act as the parent while talking to older/legacy-protocol child MCPs;
- stdio keeps authentication and provider access local;
- provider children can remain independent upstream projects rather than copied source;
- the parent can expose a much narrower read-only tool surface than each upstream server.

This is an implementation choice, not a requirement that every provider be written in TypeScript. The Primo child is Python and is launched through `uvx`.

## Current process topology

```text
MCP client / assistant
        |
        | stdio
        v
UCL Study Connector
(TypeScript, MCP v2)
        |
        +-- Moodle ---------------------------------+
        |   lazy child stdio MCP                    |
        |   moodle-mcp@0.2.0 (Node/TS)              |
        |   genuine Moodle token passed locally     |
        |             |                              |
        |             +-- selected supported file --+--> officeparser
        |                                            |
        +-- UCL Explore / Primo --------------------+
        |   lazy child stdio MCP                    |
        |   pinned primo-mcp-server (Python)         |
        |   public UCL Primo configuration           |
        |                                            |
        +-- ReadingLists@UCL ------------------------+
        |   direct public Talis HTTP                 |
        |                                            |
        +-- UCL Discovery ---------------------------+
            direct public same-host record/file HTTP
```

Child MCPs are lazy: opening UCL Study Connector does not start every provider process or perform a network request. A child starts on the first call that needs it and is reused for the process lifetime.

## Parent MCP boundary

The parent is the policy boundary. It deliberately does **not** proxy arbitrary child tools.

Current public tools:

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

The upstream Moodle server has additional assignment, grade, calendar, quiz, forum and notification functions. Their presence upstream does not make them part of UCL Study Connector. New tools require an explicit project decision and security review.

## Moodle boundary

`MoodleProvider` does not implement Moodle REST calls itself. When `UCL_MOODLE_TOKEN` is present it launches the installed `moodle-mcp@0.2.0` package using the current Node executable and the package's `dist/server.js` entry point.

Mapping:

```text
moodle_status          -> moodle_get_site_info
moodle_courses         -> moodle_list_courses
moodle_course_outline  -> moodle_get_course
moodle_resources       -> moodle_list_resources
moodle_fetch_resource  -> moodle_download_file
moodle_read_resource   -> moodle_download_file -> local officeparser extraction
```

This reuses upstream Moodle API/file authorization logic while preventing accidental exposure of its broader tool surface. The read tool never substitutes a direct Moodle file URL fetch; it still uses the upstream opaque `fileId`, so the Moodle child re-authorizes the selected file before returning bytes.

The RSS token observed in UCL Moodle is not accepted as a special case. A genuine Web Services/mobile token still has to be proven against the real account. See `AUTH.md`.

## Selected-document extraction

`src/documents/extract.ts` is the first document-processing layer. It exists to make an explicitly selected course document usable without implementing format parsers here.

Behavior:

```text
opaque Moodle fileId
 -> upstream Moodle MCP re-authorizes and downloads
 -> text content: pass through
 -> binary content: embedded resource bytes
 -> enforce 30 MB extraction limit
 -> officeparser in memory
 -> Markdown or plain text
 -> enforce 750,000-character client-output limit
```

Initial supported binary types include PDF, PPTX, DOCX, XLSX, OpenDocument formats, RTF and EPUB when supported by `officeparser`.

Extraction defaults are intentionally conservative:

- no OCR;
- no attachment/image extraction;
- ignore slide-master boilerplate;
- no raw XML/content retention;
- no writing selected documents to the repository/source tree;
- unsupported binary formats fail clearly and remain accessible through the raw fetch tool.

This is extraction, not yet a durable index. A future cache/search layer should key derived content by provider identity + source identity + provider modification metadata/content hash once real Moodle payloads have been observed.

## Primo boundary

`PrimoProvider` launches `geheharidas/primo-mcp-server` through `uvx` at the exact upstream commit recorded in `THIRD_PARTY.md`.

The parent supplies only verified public UCL discovery configuration:

```text
base URL: https://ucl.primo.exlibrisgroup.com/primaws/rest/pub
view:     44UCL_INST:UCL_VU2
tab:      Everything
scope:    MyInst_and_CI
```

The parent currently exposes only that verified broad discovery scope; it does not expose the upstream server's institution-specific Catalogue defaults until UCL's local catalogue tab/scope is independently verified.

No UCL user credential is passed to the Primo child.

The exact commit pin is part of the dependency/security contract. Upgrades should review upstream changes before advancing it.

## ReadingLists boundary

Talis Aspire has a small enough public surface for the required operations that another MCP process would add more complexity than it removes.

The adapter uses:

- public module → list linking JSON;
- public selected-list CSV/RIS export.

It validates module codes and restricts selected-list export URLs to the configured ReadingLists hostname.

## UCL Discovery boundary

Broad scholarly discovery currently starts with `library_search` through Primo. The UCL Discovery adapter handles a known repository record and an explicitly selected open file.

It:

- accepts numeric eprint IDs;
- fetches the public `/id/eprint/<id>/` record page;
- extracts compact record text and same-host file links;
- accepts file URLs only over HTTPS, on the configured Discovery host, under `/id/eprint/`;
- caps record and file sizes;
- does not offer an arbitrary URL fetcher.

A Discovery-specific search tool should be added only after a stable supported search interface has been verified. Do not encode an undocumented CGI form as if it were an API merely to duplicate Primo search.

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

Authentication/session handling remains provider-specific.

Current state:

- Moodle: local Web Services/mobile token when available; real UCL method unresolved.
- Talis: public.
- Primo: public discovery endpoint.
- UCL Discovery: public record/OA-file access.

Secrets are supplied only through local `.env`/process environment configuration and never returned by `connector_status`. Provider children receive only the environment variables they need plus the conservative environment required to launch local processes.

See `AUTH.md` and `SECURITY.md`.

## Metadata versus content

The connector explicitly distinguishes discovery from content fetch/extraction:

- `moodle_resources` lists selectable course resources;
- `moodle_fetch_resource` fetches one selected raw resource;
- `moodle_read_resource` performs the same explicit fetch and locally extracts a supported selected document;
- `library_search`/`library_record` return discovery metadata; they do not bulk-download subscribed full text;
- `ucl_discovery_record` returns record metadata/text and file links; `ucl_discovery_fetch_open_file` fetches one selected public file;
- `reading_list_for_module` locates lists; `reading_list_items` retrieves one selected list export.

This keeps network scope and copyright/licensing behavior visible rather than silently ingesting everything.

## Next data layer: cache and retrieval

The provider + single-document extraction path now exists. The next data layer, after real-account Moodle verification, should be:

```text
selected/fetched provider resource
 -> source identity + modified metadata
 -> extracted structural content
 -> content hash
 -> disposable local cache
 -> lexical search/retrieval first
 -> MCP result with provenance
```

Do not add vector infrastructure until normal lexical/structural retrieval demonstrates a real gap. Do not bulk-fetch whole courses merely to populate the cache.

## Provenance

As normalized models are added, retain at minimum:

```text
provider
source id
authoritative URL
course/module/list context where applicable
retrieved time
modified/publication metadata when available
content state: metadata-only | fetched | extracted
```

Do not flatten provider-specific IDs or structural context away merely to make one universal schema.

## Errors

Public tool failures should distinguish provider/configuration failures rather than returning silent empty results. At minimum callers need to understand:

- Moodle not configured/auth rejected;
- provider unavailable/rate-limited;
- record/resource not found;
- safety restriction rejected a URL/file;
- unsupported/oversized content;
- document extraction failure;
- downstream child MCP launch failure.

## Repository shape

Current code:

```text
src/
├── index.ts
├── config.ts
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

Future cache/retrieval/shared-model modules should be added only when implementing that functionality, not as empty architectural ceremony.
