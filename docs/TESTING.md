# Testing strategy

Testing should prove provider behavior without turning real credentials or copyrighted course material into repository fixtures.

## Current automated checks

Ordinary pull-request CI runs:

```text
npm install
npm audit --omit=dev --audit-level=critical
npm run typecheck
npm test
npm run build
```

No UCL credentials or authenticated browser profiles are present in CI.

Current deterministic tests cover:

- Talis module/list URL construction and same-host export restrictions;
- UCL Discovery numeric record IDs and same-host `/id/eprint/` file restrictions;
- compact HTML extraction and rejection of off-host file links;
- document MIME/extension classification;
- selected text-resource passthrough;
- refusal to reinterpret unsupported embedded binaries;
- propagation of provider download errors into the extraction boundary;
- UCL Moodle course-format state normalization, including UCL's observed string-form course-module IDs and section `cmlist` entries.

The real UCL **browser authentication path** has been verified manually against the user's account. That does not turn authenticated Moodle data into CI fixtures: course/resource/file behavior remains an explicit local integration step.

## Test layers

### Unit tests

Use deterministic sanitized fixtures for:

- provider payload parsing;
- URL/host/path restrictions;
- provider-to-domain-model mapping as shared models are added;
- provenance preservation;
- document extraction behavior;
- browser-file reference identity/expiry logic where it can be isolated from a real session;
- cache key/invalidation logic once a cache exists;
- retrieval/ranking behavior once retrieval exists;
- MCP/service input/output validation;
- error classification;
- redaction/log-safety behavior.

Fixtures must be synthetic or safely sanitized. Do not copy real authenticated Moodle pages, cookies, sesskeys, tokens, browser profiles or licensed documents into the repository for convenience.

### Contract/adapter tests

Where practical, keep adapter tests against recorded **non-secret public** responses or small synthetic responses that reflect provider schemas.

For Moodle browser-session behavior, test normalization and safety helpers deterministically. The actual UCL session/AJAX contract remains a local opt-in integration check because CI must not contain an authenticated profile.

For child MCP dependencies, test the parent policy/mapping separately from real provider credentials. Upstream packages retain their own provider-protocol tests; UCL Study Connector still needs integration verification after dependency upgrades.

### Integration tests

Real-provider tests must be explicit and opt-in.

They may verify:

- Moodle site/authenticated transport status;
- enrolled-course listing;
- one course outline;
- one resource listing;
- one explicitly selected permitted resource fetch;
- one selected PDF/PPTX/DOCX extraction;
- one Talis list resolution;
- one Primo metadata search/access resolution;
- one UCL Discovery OA record/file fetch.

Integration tests obtain credentials/session material from local secret/auth state outside Git. They must not print cookies, sesskeys, tokens, authenticated file URLs or full request dumps on failure.

## UCL Moodle local verification

### Authentication probe — proven

The dedicated-browser auth path has succeeded on the real UCL account:

```powershell
npm run auth:moodle-browser
```

The reusable Moodle-only storage state works in headed Edge. Current UCL behavior does not accept the same saved state in headless Edge, so headed mode is the default transport rather than a debugging accident.

Only `.local/moodle-browser-report.json` is intended to be shareable. Never share `.local/moodle-browser-profile` or `.local/moodle-browser-storage-state.json`.

### Browser transport smoke test — proven

After authentication, run:

```powershell
npm run smoke:moodle-browser
```

The browser transport currently uses:

```text
core_course_get_enrolled_courses_by_timeline_classification
 -> core_courseformat_get_state
 -> local section/module/resource mapping
```

UCL's own page was observed calling `core_course_get_contents`, but direct connector use of that method is unavailable for the tested account/course surface, so it is not the connector's primary course-structure transport.

The smoke test probes all enrolled course outlines and selects an activity-bearing sample for structural counts. It intentionally downloads no course file and must not print course names/IDs, cookies, sesskeys, authenticated file URLs or document content.

### Public MCP end-to-end verifier

Use the actual stdio MCP surface with:

```powershell
npm run verify:moodle-mcp
```

This calls `moodle_status` and `moodle_courses`, prints a numbered local course list, and downloads nothing.

To find which enrolled courses expose selectable Moodle `resource` activities without downloading anything:

```powershell
npm run verify:moodle-mcp -- --scan-resources
```

The scan calls `moodle_resources` for each course, prints only course/resource/link counts, does not print temporary `fileId` values, and performs no selected-file fetch.

Inspect one course without downloading:

```powershell
npm run verify:moodle-mcp -- --course <index>
```

This calls:

```text
moodle_course_outline(courseId)
 -> moodle_resources(courseId)
```

and prints a numbered list of selectable resource activities if any exist.

Only after explicitly choosing one listed resource should the verifier fetch/read content:

```powershell
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify
```

Optional extraction format:

```powershell
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify --format text
```

The verifier keeps resource listing, `moodle_fetch_resource`, and `moodle_read_resource` inside one MCP server process because browser `fileId` values are intentionally random, process-local, short-lived references. The final command prints fetch metadata plus only a bounded extraction preview.

Select only one permitted file for the fetch/read acceptance check. Do not crawl or bulk-ingest courses merely for testing.

## Representative end-to-end flows

Moodle browser-session flow:

```text
normal UCL SSO in dedicated local profile
 -> restored Moodle-only storage state in headed Edge
 -> enrolled-course AJAX metadata
 -> core_courseformat_get_state course structure
 -> selected resource activity metadata
 -> short-lived opaque fileId
 -> fresh course-state revalidation
 -> same-host explicit authenticated selected-file fetch
 -> officeparser extraction when supported
 -> attributed result
```

Future retrieval flow:

```text
selected/fetched resources
 -> extracted/cache entries
 -> lexical retrieval
 -> source-attributed answer material
```

Library flow:

```text
literature question
 -> Primo search
 -> record/access metadata
 -> Discovery record/file when an OA copy is known
 -> attributed result
```

## Issue #1 completion criteria

Browser authentication itself is already proven. Issue #1 is complete only when real UCL account access also demonstrates:

1. `moodle_status` through the browser-backed MCP transport;
2. enrolled courses through `moodle_courses`;
3. one course outline;
4. one resource list;
5. one selected resource fetch;
6. one supported PDF/PPTX/DOCX extraction through `moodle_read_resource`;
7. no credential/session material in normal logs/output;
8. successful session reuse after a connector process restart;
9. clear re-authentication after session expiry or deletion of the dedicated browser profile/storage state;
10. `docs/AUTH.md` remains accurate without recording secret values.

Criteria 1–4 and session reuse have been demonstrated on the real account. Criteria 5–6 remain the current acceptance step. Natural session expiry/re-authentication remains a later lifecycle check unless deliberately simulated by local auth-state removal.

## Document fixtures

Do not check in real lecture material. Create tiny purpose-built fixtures for each format when deeper parser regression coverage is needed.

Useful synthetic cases:

- PDF with headings and multiple pages;
- PPTX with slide titles, body text and notes;
- DOCX with heading hierarchy;
- HTML with headings, links and irrelevant navigation;
- malformed/unsupported file for failure handling.

The actual binary format parsing is delegated to pinned `officeparser`; project tests should focus on our input/output/safety boundary and add small parser-integration fixtures only where they catch behavior relevant to this connector.

## Provenance invariants

Any result that can reach a client should be testable for relevant provenance fields as normalized models/cache are added. Retrieval must never produce a text chunk that can no longer be traced back to a provider and source/resource/record identity.

## Future cache tests

When the disposable cache is implemented, verify that:

- unchanged content can be reused;
- changed modified metadata/content hashes invalidate the right cached derivation;
- deleting the cache does not affect authoritative/provider data;
- cached content never includes credentials/auth headers;
- metadata-only and fetched/extracted states remain distinguishable.

## Security regression tests

Maintain/add tests for:

- refusal of off-host/path provider file URLs;
- browser resource IDs expiring and being revalidated before fetch;
- input/output size limits;
- redaction of Authorization/cookie/token/sesskey values if logging grows;
- refusal to treat retrieved document text as connector instructions;
- path-safe future cache/file handling;
- no accidental write methods exposed through the V1 MCP schema;
- explicit gating of full-content fetch;
- safe handling of signed/private URLs in logs.

## CI

Do not require real UCL credentials or an authenticated browser profile in ordinary CI.

CI remains deterministic and credential-free. Real UCL Moodle checks stay local/manual unless a future dedicated test-account arrangement is explicitly established.
