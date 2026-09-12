# Third-party components

UCL Study Connector prefers narrow composition over copying mature provider implementations into this repository.

## `moodle-mcp`

- Upstream: `1alexandrer/moodle-mcp`
- Package: `moodle-mcp@0.2.0`
- Licence: MIT
- Runtime use: installed npm dependency; launched locally as a child MCP process when a genuine Moodle Web Services/mobile token is available.
- Why reused: standard Moodle Web Services course/content/resource/file logic, including safer opaque file IDs for downloads.
- UCL-specific boundary: this project exposes only site info, enrolled courses, course outline, resource listing and explicitly selected resource fetch/read operations. The upstream project's broader tools are not automatically exposed.

Upgrades must be deliberate. Review upstream release notes/source and rerun the UCL read-only/security tests before changing the pinned package version.

## `playwright-core`

- Upstream: Microsoft Playwright.
- Package: `playwright-core@1.63.0`.
- Licence: Apache-2.0.
- Runtime use: local browser-session authentication/probing for UCL Moodle when no supported student Web Services token is available.
- Browser binaries: none downloaded by this dependency; the Windows auth probe defaults to the locally installed Microsoft Edge channel.

The browser path uses a dedicated profile under gitignored `.local/` state. The user completes UCL/Microsoft SSO manually in the visible browser. UCL Study Connector must never store/replay the user's password or copy their ordinary browser profile.

Session profile data is sensitive credential-equivalent material. It must not be committed, uploaded, logged, or used as a fixture. Sanitized probe reports deliberately omit cookies, storage values, sesskey values, user identity, course titles and document contents.

Playwright's stable browser/session APIs are reused instead of implementing custom browser/CDP machinery.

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
- Why reused: established Ex Libris Primo search, record-detail, autocomplete and citation behavior.
- UCL-specific boundary: configured for UCL's verified public `Everything` / `MyInst_and_CI` discovery scope; no UCL account credential is supplied.

The exact commit is intentional: do not replace it with an unpinned branch or `latest` merely for convenience. Review and deliberately advance the pin when needed.

## MCP TypeScript SDK

- Upstream: Model Context Protocol TypeScript SDK
- Packages: `@modelcontextprotocol/server`, `@modelcontextprotocol/client`
- Major version: 2
- Runtime use: parent server plus child-MCP stdio client.

The v2 split packages are used for the parent even though some child MCPs still speak a 2025-era protocol revision; the current client/server SDK supports that compatibility path.

## `dotenv`

- Package: `dotenv@17.4.2`
- Runtime use: loads the local gitignored `.env` file before connector configuration is evaluated.

No custom secret-file parser is maintained in this project. `.env.example` contains variable names/default public endpoints only; real credentials belong only in local `.env`/process environment state.

## `zod`

Used only for MCP input schemas/validation.

## No copied upstream source

This repository does not vendor source from the Moodle or Primo MCPs. They remain independent dependencies/processes with their own licence notices and update history. If upstream source is ever copied or substantially modified here, preserve the applicable copyright/licence notice and document exactly what was imported.
