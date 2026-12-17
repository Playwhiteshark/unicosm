# Third-party components

Unicosm prefers narrow composition over copying mature provider implementations into this repository.

## Moodle app API (no dependency)

Moodle access uses Moodle's own mobile web service (`moodle_mobile_app`) through a small in-repository client (`src/moodle/ws-client.ts`, `src/moodle/token-client.ts`). It replaced an earlier dependency, `moodle-mcp@0.2.0` (`1alexandrer/moodle-mcp`, MIT). The reasons for the replacement were:

- the connector needed the same output shapes as its browser transport (completion, dates, grades coverage, quiz results, announcements), which `moodle-mcp` does not produce;
- read-only enforcement has to happen inside the connector, with a fixed function allowlist, not in a child process with a wider tool set.

The sign-in follows the documented Moodle app launch hand-off used by the official Moodle app (`moodlehq/moodleapp`, Apache-2.0); no app code is copied.

## `playwright-core`

- Upstream: Microsoft Playwright.
- Package: `playwright-core@1.63.0`.
- Licence: Apache-2.0.
- Runtime use: the Moodle browser-session transport (recordings, Union, and the no-token fallback) and the interactive SSO bootstrap.
- Browser binaries: none downloaded by this dependency; Windows defaults to the locally installed Microsoft Edge channel.

The browser path uses a dedicated persistent profile inside the settings folder (never committed). The user completes SSO manually in a visible browser; normal MCP reads later reuse the profile headlessly.

Playwright is used for:

- persistent local browser/session state;
- authenticated Moodle page context;
- Moodle's own `/lib/ajax/service.php` calls using the page's normal session `sesskey`;
- same-host selected-file requests through the BrowserContext request client.

It is **not** exposed as a generic MCP browser tool. The connector does not store/replay the user's password or copy/read their ordinary browser profile.

Session profile data is sensitive credential-equivalent material. It must not be committed, uploaded, logged or used as a fixture. The `sesskey` value remains inside page context and authenticated file URLs are not returned to MCP clients.

Playwright's maintained browser/session primitives are reused instead of implementing custom CDP/browser storage machinery.

## `officeparser`

- Upstream: `harshankur/officeParser`
- Package: `officeparser@7.8.0`
- Licence: MIT
- Runtime use: parses bytes returned by an explicitly selected Moodle file download; no temporary lecture file is required.
- Formats used initially: PDF, DOCX, PPTX and other common Office/OpenDocument formats supported by the package.
- Safety configuration: OCR off, attachment extraction off, slide-master extraction ignored, raw XML/content disabled, input capped at 30 MB and client-facing extracted text capped at 750,000 characters.

### PDF.js security override

`officeparser@7.8.0` declares `pdfjs-dist@6.1.200`. That release is affected by `GHSA-hq66-cqwq-w95j` / `CVE-2026-16633` (high severity; arbitrary JavaScript execution when scripting is enabled). The first patched `pdfjs-dist` release is `6.2.108`.

Until officeparser publishes the corresponding dependency bump, this project has a narrow npm override:

```json
{
  "overrides": {
    "officeparser": {
      "pdfjs-dist": "6.2.108"
    }
  }
}
```

This matches the dependency bump already proposed upstream for the advisory. Remove the override only after upgrading officeparser to a release that itself requires a patched PDF.js version and after rerunning document tests/audit.

This library replaces format-specific home-grown parsers. Upgrade deliberately because document parsing is a security-sensitive boundary and parser behavior/format support can change materially between releases.

## `primo-mcp-server`

- Upstream: `geheharidas/primo-mcp-server`
- Licence: MIT
- Runtime use: launched lazily with `uvx` from an exact Git commit.
- Pinned commit: `9637a0d31df506db0aecec181d33c3b09d8c88ac`
- Dependency constraint: launched with `--with "mcp>=1.2,<2"`. The upstream commit leaves `mcp` unbounded, and a later fresh resolve pulled mcp 2.x, which removed `mcp.server.fastmcp`, so the server crashed at import (seen in the container image CI).
- Why reused: established Ex Libris Primo search, record-detail, autocomplete and citation behavior.
- UCL-specific boundary: configured for UCL's verified public `Everything` / `MyInst_and_CI` discovery scope; no UCL account credential is supplied.

The exact commit is intentional: do not replace it with an unpinned branch or `latest` merely for convenience. Review and deliberately advance the pin when needed.

### Citation formatting ported for the Worker

The Cloudflare Worker cannot run the Python child, so `library_cite` there uses `src/library/citations.ts`: a TypeScript port of the citation formatting (`src/primo_mcp_server/citations.py`) and record parsing (`models.py`) of the same pinned commit, so citations read the same in both places. The file keeps upstream's MIT licence notice (copyright Gehe Haridas). When the pin moves, compare upstream's citation code with the port. `library_suggest` in the Worker calls Primo VE's public `suggest` endpoint directly and copies no code.

## MCP TypeScript SDK

- Upstream: Model Context Protocol TypeScript SDK
- Packages: `@modelcontextprotocol/server`, `@modelcontextprotocol/client`
- Direct packages: `@modelcontextprotocol/server@^2.4.0`, `@modelcontextprotocol/client@^2.4.0`
- Runtime use: parent server plus child-MCP stdio client.

The v2 split packages are used for the parent even though some child MCPs still speak a 2025-era protocol revision; the current client/server SDK supports that compatibility path.

## `dotenv`

- Package: `dotenv@17.4.2`
- Runtime use: loads the local gitignored `.env` file and the settings file before connector configuration is evaluated.

No custom secret-file parser is maintained in this project. `.env.example` contains variable names/default public endpoints only; real credentials belong only in local settings/process environment state.

## `ical.js`

- Upstream: `kewisch/ical.js`.
- Package: `ical.js@2.2.1` (exact pin).
- Licence: MPL-2.0. Used unmodified as a dependency; no source is copied.
- Runtime use: the timetable module (`src/timetable/ical.ts`) parses the student's calendar (`.ics`) feeds and expands repeating events, cancellations and moved occurrences, on a computer and in the Cloudflare Worker.
- Why reused: recurrence rules, time zones and exceptions are where hand-written iCalendar parsers usually go wrong.

Upgrade deliberately and rerun `tests/timetable.test.ts`.

## `zod`

Used only for MCP input schemas/validation.

## Python `websockets`

- Package: `websockets==17.4`.
- Licence: BSD-3-Clause.
- Runtime use: the home-egress agent's outbound authenticated WebSocket to the relay Worker.
- Compatibility: Python 3.11+ and distributed as a pure-Python wheel suitable for small devices such as a Raspberry Pi Zero W (armv6).

The agent exposes no listener and uses this dependency only for the framed tunnel transport. Keep the version pinned and review its changelog/API before upgrading.

## Copied upstream source

This repository does not vendor the Moodle or Primo MCPs; they remain independent dependencies/processes with their own licence notices and update history. The one exception is the citation port in `src/library/citations.ts` (see [Citation formatting ported for the Worker](#citation-formatting-ported-for-the-worker)), which keeps upstream's MIT notice. If upstream source is copied or substantially modified here again, preserve the applicable copyright/licence notice and document exactly what was imported.
