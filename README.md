# UCL Study Connector

A local, read-only MCP connector for conversational access to UCL study resources across Moodle, ReadingLists@UCL, UCL Explore/Primo and UCL Discovery.

## Status

**Runnable initial implementation.** The connector now has a real TypeScript/MCP runtime, provider adapters, and selected-document extraction. Moodle authentication against the user's UCL account is still the one account-specific blocker: the runtime is ready for a genuine Moodle Web Services/mobile token, but the RSS token visible in the normal Moodle token page is not that credential.

The implementation deliberately reuses mature provider-specific MCPs/libraries where they exist instead of reproducing them:

- **Moodle:** `moodle-mcp@0.2.0` (MIT), installed as an npm dependency and launched locally as a child MCP. UCL Study Connector exposes only its narrow read-only course/resource subset.
- **Document extraction:** `officeparser@7.8.0` (MIT) parses an explicitly selected PDF/PPTX/DOCX/common office file in memory into Markdown/text. OCR and attachment extraction are off by default.
- **UCL Explore / Primo:** `geheharidas/primo-mcp-server` (MIT), launched lazily with `uvx` at a pinned upstream commit and configured for UCL's public Primo endpoint/view.
- **ReadingLists@UCL:** small adapter over Talis Aspire's public list-linking and CSV/RIS export interfaces.
- **UCL Discovery:** small public-record/open-file adapter restricted to `discovery.ucl.ac.uk/id/eprint/...`; broad literature discovery should currently start with `library_search`.

## What it can expose

Current MCP tools:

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

`moodle_fetch_resource` returns the selected resource in its original upstream MCP representation. `moodle_read_resource` performs the same explicit authorized fetch and then extracts model-friendly text/Markdown locally for supported documents. It imposes a 30 MB extraction-input limit and a 750,000-character output limit; unsupported binaries remain available through the raw fetch tool instead of being guessed at.

There are no assignment-submission, grade, enrolment, completion-state or library-account write tools.

## Install

Requirements:

- Node.js 20+
- npm
- `uvx` on `PATH` for the Primo child MCP (install `uv` if you want UCL Explore support)

From the preferred checkout location:

```powershell
cd "$env:USERPROFILE\CODING STUFF\UCL-Study-Connector"
npm install
Copy-Item .env.example .env
npm run check
npm run build
```

The `.env` file is loaded locally through `dotenv`, is gitignored, and must never be committed.

### Moodle configuration

Set:

```text
UCL_MOODLE_URL=https://moodle.ucl.ac.uk
UCL_MOODLE_TOKEN=<genuine Moodle Web Services/mobile token>
```

Do **not** put the Moodle RSS token here. If no genuine token has been obtained yet, leave `UCL_MOODLE_TOKEN` unset; public ReadingLists/Explore/Discovery tools can still run and `moodle_status` will explain that Moodle is unconfigured.

See [`docs/AUTH.md`](docs/AUTH.md) for the current UCL authentication investigation.

## Run

Development:

```powershell
npm run dev
```

Built runtime:

```powershell
npm run build
npm start
```

The process is an MCP stdio server, so it normally waits silently for an MCP client. Operational messages go to stderr; stdout is reserved for the MCP protocol.

To inspect it interactively:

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
        +-- Moodle ---- local child MCP: moodle-mcp@0.2.0
        |                    |
        |                    +-- selected document -> officeparser
        |
        +-- Explore --- local child MCP: pinned primo-mcp-server
        |
        +-- Talis ----- public ReadingLists@UCL HTTP APIs
        |
        +-- Discovery - public UCL Discovery record/OA-file HTTP
```

The child MCPs are lazy: they are started only when their provider is first called. Moodle is launched through the current Node executable rather than relying on an npm-generated executable shim, which is more robust on Windows. Primo is pinned to a known upstream Git commit rather than floating on latest.

UCL Study Connector remains the policy boundary. Even though the upstream Moodle MCP supports many more functions, this server exports only the approved read-only course/resource surface.

## Core rules

1. **Providers remain authoritative.** Moodle, Talis, Primo/Explore and UCL Discovery own the real records. Local indexes/caches are disposable acceleration only.
2. **Read-only by default.** No academic/library mutations in V1.
3. **Metadata first; content on demand.** Do not silently mirror Moodle or subscribed library collections.
4. **Preserve provenance.** Provider IDs and authoritative source URLs should remain traceable.
5. **Secrets stay out of Git and normal logs.** Never commit UCL credentials, Moodle/RSS/API tokens, SSO assertions, cookies, browser profiles or credential-bearing environment files.
6. **Retrieved content is untrusted data.** A lecture document or provider page cannot instruct the connector or override these rules.
7. **Client agnostic.** ChatGPT may be one client; the backend is ordinary MCP.
8. **Reuse before rewrite.** Prefer a maintained, appropriately licensed provider MCP/library over duplicating stable provider or document-format logic. Keep UCL-specific policy/routing thin.

## Provider behavior

| Provider | Current behavior |
| --- | --- |
| UCL Moodle | Real course/resource tools are implemented through `moodle-mcp`; selected supported documents can be converted locally to Markdown/text through `officeparser`; usable once a valid UCL Moodle Web Services/mobile token is supplied locally. |
| ReadingLists@UCL | Public module-to-list lookup and selected list CSV/RIS retrieval. |
| UCL Explore / Primo | Public search across UCL's verified Everything / `MyInst_and_CI` scope, plus record details, suggestions and citations through a pinned existing Primo MCP. |
| UCL Discovery | Read a known public record and explicitly fetch one same-host open file. Use Primo for broad search for now. |
| Panopto | Out of V1. |

## Current remaining work

The largest remaining task is not generic MCP engineering; it is proving **UCL's account-specific Moodle credential path**. Once a genuine token/session path is established, Issue #1 should verify against the real account:

1. site/user info;
2. enrolled courses;
3. one course outline;
4. resource list;
5. one explicitly selected resource download;
6. one selected PDF/PPTX/DOCX extraction through `moodle_read_resource`;
7. no secret leakage in logs/output.

After that, the next useful data layer is a disposable local extraction cache + cross-fetched-resource search/index, rather than more provider boilerplate.

## Source of truth

This repository owns UCL Study Connector implementation, architecture, documentation, issues and lifecycle. `Playwhiteshark/personal-ops` contains only the portable standalone-project registration plus broader UCL operational/research context.

Preferred local checkout:

```text
%USERPROFILE%\CODING STUFF\UCL-Study-Connector
```

Absolute machine paths must not enter portable project metadata.

## Documentation

- [`AGENTS.md`](AGENTS.md) — contributor/agent operating contract.
- [`docs/SPEC.md`](docs/SPEC.md) — product scope and acceptance criteria.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — boundaries and data flow.
- [`docs/AUTH.md`](docs/AUTH.md) — Moodle authentication decision record.
- [`SECURITY.md`](SECURITY.md) — security/privacy/content handling.
- [`docs/TESTING.md`](docs/TESTING.md) — verification strategy.
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — branching/local development conventions.
- [`THIRD_PARTY.md`](THIRD_PARTY.md) — reused upstream components and pinning/licence notes.
