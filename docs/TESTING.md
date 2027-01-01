# Testing strategy

Testing must prove connector behavior without turning real credentials or copyrighted course material into repository fixtures.

## CI

Every pull request runs:

```text
npm ci
npm audit --omit=dev --audit-level=high
npm run typecheck
npm test
npm run build
```

CI contains no UCL credentials, authenticated browser profile, reusable Moodle storage state or real teaching documents.

The CI workflows (`ci.yml`, `relay-worker-ci.yml`) run in this repository and in forks, but not in copies made by the Deploy button (`if: github.repository == 'Playwhiteshark/unicosm' || github.event.repository.fork`). The Update Unicosm workflow (`update-unicosm.yml`) runs only by hand, and only outside this repository. Publish to npm (`publish-npm.yml`) runs only in this repository, when a release is published or when started by hand ([`DEVELOPMENT.md`](DEVELOPMENT.md#releasing)).

## Deterministic tests

Synthetic/public tests cover:

- Talis module/list URL construction and same-host export restrictions;
- UCL Discovery record/file restrictions and compact text extraction;
- Archimed Syracuse library search (`tests/syracuse.test.ts`, synthetic `tests/fixtures/syracuse-search.json`): field mapping, description/facet bounds, same-host record URLs, request URL/method/body/User-Agent, 0-based paging across the server's page sizes, failure and browser-check errors, `library_search` tool output, and profile/config validation for Primo and Syracuse library types;
- document MIME/extension classification and provider-error propagation;
- UCL Moodle course-format state normalization, including UCL's observed numeric-string IDs;
- Moodle page-fallback sparse-section enumeration, redirected/duplicate section handling, incomplete-result cache behavior, and non-file activity preservation;
- rendered Label/Text-and-media enrichment (including one-section-per-page section-ID reads), bounded full names/descriptions, embedded-link/file deduplication, and explicit Page activity reads;
- browser resource-response trust classification;
- browser idle-close timing, active-call exclusion and close/reopen serialization;
- Moodle-only browser cookie applicability helpers;
- disposable document-cache persistence;
- stable-source overwrite/invalidation behavior;
- BM25-style lexical retrieval and Moodle provenance preservation;
- cache reset producing an empty searchable store;
- Moodle quiz results from synthetic quiz view pages (`tests/fixtures/moodle-quiz-view-*.html` and their extracted snapshots):
  - a pre-4.4 attempts table with a final grade and feedback;
  - 4.4+ attempt cards with several attempts, a grade so far and an attempt awaiting manual grading;
  - review settings that hide marks (`not-released`, never zero);
  - a real zero, in-progress, no-attempts, and a redirect reported as `unavailable`;
  - score formats; no review links in the output;
  - visible-quiz and enrolled-course validation, the 10-page cap, and per-quiz versus session-wide failures;
  - grade-report coverage (activities missing from the report) and the warning for skipped data rows.
- Moodle user grade report parsing from a synthetic Moodle 4.5 report (`tests/fixtures/moodle-grade-report-4.5.html` and its extracted snapshot): numeric, zero, not-shown, hidden-until-release, scale and error grades; excluded/empty weight hints; nested formative categories with external-tool items; category and course totals; feedback bounding; off-site link rejection; partial/unavailable/empty statuses; enrolled-course refusal; and no Moodle user ID or feedback file URL in output. Set `UCL_TEST_BROWSER_CHANNEL=msedge` (or `chromium`) to also run the production in-page extractor on the fixture HTML in a real browser and compare it with the committed snapshot; regenerate the snapshot with `npx tsx tests/grade-report-browser.ts <fixture.html> <snapshot.json>`.
- Moodle activity search and completion (`tests/moodle-activity-search.test.ts`): course-state completion mapping (complete, pass, fail, incomplete, string values, 4.3+ overall completion, not-tracked versus unknown); rendered completion and activity dates from a synthetic Moodle 4.5 section page (`tests/fixtures/moodle-course-activities-4.5.html` and its snapshot: completion dropdown, condition lines, manual toggles, a failed condition, close dates, a label); search ranking (name over section over label text, labels below activities), word/case/accent/punctuation matching, snippets, modname filter and limit; and `findActivity` over synthetic multi-course state (two similarly named activities in one call, hidden activities skipped, a failing course reported under `incomplete`, session failures surfaced, non-enrolled IDs refused) plus outline completion and dates.
- Moodle announcements (`tests/moodle-announcements.test.ts`): synthetic Moodle 4.5 forum list and discussion pages (`tests/fixtures/moodle-forum-view-4.5.html`, `moodle-forum-discuss-4.5.html` and snapshots): discussion IDs, pinned flag and row times; opening-post subject, author, ISO time, sanitised body without script text, reply count and attachment names; link classification (activity links to module IDs, file links without URLs, credential-bearing and non-https links dropped); and the client's window/limit/stop logic with a fixed clock, warnings for unreadable discussions, Q&A forums never opened, and enrolled-course refusal. With `UCL_TEST_BROWSER_CHANNEL` set, the production in-page extractors are run on the fixture HTML and compared with the committed snapshots; regenerate them with `npx tsx tests/activity-browser.ts activities|forum|discussion <fixture.html> <snapshot.json>`.
- the relay Worker's built-in runtime (`tests/relay-builtin.test.ts`): setup access values verify only for the same secret, account and lifetime, and setup links point at the Worker's own `/setup`; Moodle addresses are normalised from what a student pastes; the launch URL always asks for the confirmation page and keeps the passport; tokens are accepted from any app scheme (including a branded app) only with a matching signature, and web addresses are refused; HTML helpers keep links and readable text.
- OAuth verifier callbacks (`tests/relay-oauth-client.test.ts`, synthetic responses): both the continuation page and legacy 302 preserve the code and state; a mismatched state, missing code, missing callback or rejected pairing is refused without network access.
- relay grant routing (`tests/relay-grant-route.test.ts`): an owner grant goes to the paired helper and the Worker, also on a relay that still has secrets from a 0.4.x server-mode setup; the reviewer demo keeps its own route; grants for any other account are refused and never fall back to the owner.
- Worker lecture recordings (`tests/relay-panopto.test.ts`, synthetic Panopto answers): folder matching prefers this year's folder for the course; the sign-in redirects back to the Worker with a one-time state and no PKCE; listing a folder and reading a transcript, refreshing the token first; a recording from another folder is refused; two calls refreshing at once keep the sign-in, and a genuinely revoked one ends it; credentials never follow a redirect to another site.
- Which side answers (`tests/relay-routing.test.ts`): with a helper connected the computer answers first within 45 seconds and its real answers stand, errors included; going offline, timing out, a lapsed sign-in or an unapproved tool hands the call to the Worker, and when neither can answer both reasons are shown; `connector_status` and `document_cache_status` show both sides; `document_search` merges both caches best first, once per file.
- Worker document cache (`tests/relay-documents.test.ts`, over Node's built-in SQLite, skipped where it has no FTS5): search results keep provenance and rank better matches first, a re-read replaces the old copy, course filters, eviction of the least recently read, and chunking (Windows line endings included).
- Worker public modules (`tests/relay-public.test.ts`, synthetic Primo answers): `library_cite` looks each record up once, a few at a time and at most 40 per call, and tells a missing record from an unreachable catalogue.
- Moodle browser transport and Panopto on a computer (`tests/moodle-browser.test.ts`): the resource file is preferred over embedded images, forced downloads get a MIME type, folder pages yield only their own files, bot-check pages and course links are recognised, Panopto captions become merged timestamped lines without invented speakers, and a slow recordings listing is shared and abandoned when stalled.
- What changed on Moodle (`tests/moodle-changes.test.ts`): changes are named from the outline with the student's own activity left out (per activity type where Moodle's names differ), only content files newer than the date are named (20 at most, the rest counted), links with keys and secrets in error text are removed, Moodle's skip warnings and partly loaded courses are reported, courses that ended over 60 days before are skipped unless named, a failing course doesn't hide the others while an expired sign-in or the same refusal everywhere ends the call, a connection error never marks an activity type broken, the request cap counts requests actually sent and the time budget includes the course list, `limit` says when it cut, and dates are read strictly in the profile's time zone (summer time, invalid calendar dates, missing offsets).
- Moodle deadlines (`tests/moodle-deadlines.test.ts`): more than 50 deadlines are read page by page, and a page cap says the list was cut short.
- Setup from the chat (`tests/setup-tools.test.ts`, a temporary settings folder and a stand-in sign-in): only a public https address is taken as a Moodle; what's left follows from the university, parts, browser and sign-ins; nothing opens before the university is saved; a second call waits for the open window instead of opening another; each save and finished sign-in reloads the server; a failed sign-in gives its reason and can be retried; switching university needs a yes. `npm run build:mcpb` also checks that the bundled server starts, reads a PDF and has no files for one operating system only.
- Release version (`tests/packaging.test.ts`): `package.json`, `relay-worker/package.json`, the MCPB manifest, the plugin and its pinned `npx` command all name the same version.
- Run modes and Wrangler configs (`tests/packaging.test.ts`): `UNICOSM_MODE` defaults to `local`, and the retired `server` reads as `helper`; both Wrangler configs declare the same Durable Objects and mark the retired `EgressTunnel` as deleted.
- the timetable (`tests/timetable.test.ts`, synthetic calendars): wall-clock times in a named zone across daylight saving; repeats, EXDATEs, moved and cancelled occurrences; event kinds and module codes; `webcal://` normalisation and link redaction; `timetable_events` merging Moodle deadlines and caching the feed; `timetable_next`; an expired link explained while Moodle deadlines still come back; the answer with no link set up.
- study spaces (`tests/libcal.test.ts`, synthetic `tests/fixtures/libcal-spaces-rooms.html`, `libcal-spaces-seats.html`, `libcal-grid.json`): room and seat group pages; one GET and one read-only grid POST per group with the caller's User-Agent; seat paging and a server that ignores paging; dropped checksums; free-block merging with time, capacity and length filters; 403/429 and non-LibCal answers raise `LibCalUnavailableError` without retrying; no request ever goes to a booking path.
- the `study_spaces` service over a fake LibCal (`tests/study-spaces.test.ts`): on a computer `location: "all"` checks every room group in one call, in the order asked; the Worker's per-call cap checks the first groups and names the rest under `skipped`; listing places without asking the booking site; matching a location by part of its name or its LibCal ID; `kind`, dates in the university's time zone, time, size and length filters; one failing group reported under `problems` while the others answer; room lists cached between calls; input checks.
- update notices (`tests/updates.test.ts`, a fake `fetch`): version ordering, with pre-releases before their release; one `HEAD` request to `/releases/latest` with Unicosm's own User-Agent, reading only a 3xx redirect to a release tag; the answer kept 12 hours and a failed check retried after 1 hour; anything unexpected meaning "unknown"; an `update` notice only when the release is newer, with the steps for a computer or the Worker; `UNICOSM_UPDATE_CHECK=off` making no request; which copies `security-releases.json` marks as missing a security fix, and the three wordings; when an ordinary answer carries the notice, without waiting for the check.
- updating a button-made copy (`tests/update-from-release.test.ts`, with git repositories made in a temporary folder): JSONC parsing; merging `wrangler.jsonc` so the copy's name, account, routes, resource IDs and vars stay while the release's bindings come in; a full update that brings in the release, removes files it deleted and leaves the copy's workflows alone; a never-edited `wrangler.jsonc` taken from the release as it is.
- citation formatting for the Worker (`tests/citations.test.ts`): fields read from a Primo document, every style for an article, a book without authors, and cleaned catalogue dates and statements of responsibility.

Use synthetic fixtures for cache/retrieval behavior. Never check a real authenticated Moodle page, browser state, cookie, sesskey, final private file URL or licensed document into the repository merely to make a test convenient.

## Real-account integration checks

Real-account checks are explicit, opt-in and local; CI never holds credentials. Through the actual public MCP surface they cover:

1. browser-session authentication through normal SSO;
2. `learning_platform_status`;
3. enrolled courses through `courses`;
4. course structure through `course_outline`;
5. metadata-only resource listing through `course_resources`;
6. explicit selected PDF fetch through `fetch_resource`;
7. PDF extraction through `read_resource`;
8. session reuse across connector/verifier process restarts;
9. clean auth-required failure after local auth-state removal;
10. recovery by signing in again, followed by a successful course listing and selected PDF fetch/extraction.

The fetched file should pass PDF header/EOF integrity checks before extraction. No real account material is copied into CI as a result.

### Cloudflare-only Worker

The built-in runtime was checked end to end on a test deployment of the root `wrangler.jsonc`: OAuth sign-in with the pairing code, then MCP `tools/list` and `tools/call` against the Worker's `/mcp`.

## Moodle verification commands

Authenticate/refresh the browser session:

```powershell
unicosm signin recordings     # developers: npm run auth:moodle-browser
```

Sanitized structural smoke test, no file download:

```powershell
npm run smoke:moodle-browser
```

Moodle app token transport (counts only; signs in first if needed):

```powershell
unicosm signin moodle         # developers: npm run auth:moodle-app
npm run verify:moodle-app
```

It checks status, every course's outline and resources, activity search, grades, quizzes, announcements and what changed in the last 30 days, reads one file, and confirms a write function is refused before any request. Unit tests with fixtures are in `tests/moodle-app-token.test.ts`.

The public MCP verifier below runs on whichever Moodle transport is active, so it covers the token path too.

Public MCP status/course listing:

```powershell
npm run verify:moodle-mcp
```

Grades through the local stdio MCP server. This is opt-in and uses a real account. By default it prints only a redacted shape per course (status, columns, counts, row kinds, grade states) and checks that a non-enrolled course ID is refused. `--details` adds the full parsed report for private comparison with Moodle on this machine; never paste that output into issues, PRs, CI or shared chats.

```powershell
npm run verify:moodle-grades -- --courses ABCD0001,ABCD0002
```

If the real report does not parse, `npm run diagnose:moodle-grades -- <courseId>` prints the report's table structure with names reduced to lengths and values masked.

Metadata-only scan for courses with selectable resource activities:

```powershell
npm run verify:moodle-mcp -- --scan-resources
```

Inspect one course without downloading:

```powershell
npm run verify:moodle-mcp -- --course <index>
```

Explicitly fetch/read one selected resource:

```powershell
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify
```

Optional extraction format:

```powershell
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify --format text
```

The verifier keeps listing/fetch/read in one MCP process because browser `fileId` values are deliberately random, process-local and short-lived. It prints only bounded extraction output and sanitized fetch metadata.

## Browser transport

Structure path on UCL Moodle:

```text
core_course_get_enrolled_courses_by_timeline_classification
 -> core_courseformat_get_state
 -> local section/module/resource mapping
```

Routine local calls default to a headless browser to guarantee no visible window. A saved state may be accepted only in a headed browser, so an always-on Linux helper may use headed Chromium under Xvfb. On such a machine, `xvfb-run -a npm run verify:hosted-preflight -- --launch-browser` (from a clone) checks that the browser starts and the document cache is writable, and reports whether the sign-ins and relay settings are there (`--require-private-state` makes those required too); it prints no secrets.

For selected files:

```text
same-host Moodle resource activity
 -> fresh visibility revalidation
 -> normal authenticated browser navigation
 -> browser-authorized HTTPS final document response
 -> internal final-file byte retrieval
 -> extraction
```

A final document host may differ from the configured Moodle host; that redirect is accepted only after the selected current Moodle activity initiated the browser navigation. Final authenticated/private file URLs must not be logged or returned.

## Cache/retrieval tests

The cache is derived local state over **explicitly read** documents only.

Deterministic tests must prove:

- stable source identity is independent of transient browser fileId values;
- extracted content and provenance survive process-local cache reloads;
- a changed content hash replaces the derivation for only that stable source;
- unchanged rereads are distinguishable from changed content;
- search can rank across multiple cached documents;
- results include provider/source/course/module/section attribution where available;
- clearing the cache leaves an empty store and has no provider-side effect;
- corrupt disposable cache records do not make providers unavailable.

For browser-session resources, invalidation uses SHA-256 of the downloaded source bytes on explicit re-read. `core_courseformat_get_state` does not expose a reliable resource modified timestamp for this purpose, so tests must not invent one.

`document_search` itself is local-only and must never trigger Moodle/file downloads. A provider-side change is observed the next time that source is explicitly read, not by a background watcher.

## Real cache acceptance

The real-account acceptance sequence is:

```text
npm run cache:clear
 -> document_cache_status shows empty
 -> explicitly list/select/read one permitted Moodle document
 -> read output reports local cache updated
 -> document_cache_status shows one cached document
 -> document_search finds a known phrase/topic with Moodle provenance
 -> repeat document_search and confirm no browser/provider fetch occurs
 -> explicitly re-read the same source and confirm unchanged/updated state as appropriate
 -> npm run cache:clear
 -> document_cache_status/search return empty again
```

Only documents deliberately selected for the test should be read. Do not crawl courses just to populate the cache.

## Test layering

### Unit tests

Use synthetic data for parsing, ranking, cache keys/invalidation, provenance, error classification, redaction and local lifecycle behavior.

### Adapter/contract tests

Use public/non-secret responses or small synthetic schema fixtures where practical. Browser-session behavior remains an explicit local integration check because normal CI must not hold authenticated state.

### Provider integration tests

Keep real-provider checks opt-in and minimal: one representative operation/file is enough to prove the boundary. Do not turn integration testing into mirroring or load testing of provider systems.

## Security invariants

Maintain tests/reviews for:

- no provider write methods exposed;
- explicit gating of full-content fetch;
- browser resource IDs revalidated before fetch;
- input/output size limits;
- no cookies/tokens/sesskeys/auth headers/private file URLs in normal logs or cache records;
- retrieved document text treated as data rather than connector instructions;
- cache deletion never affecting authoritative/provider data.

## Document parser fixtures

If deeper parser regression coverage is needed, create tiny purpose-built synthetic files (PDF/PPTX/DOCX/etc.). Do not commit actual lecture material.

The binary parsing implementation is delegated to pinned `officeparser`; project tests should focus on the connector's input/output/security boundary and only add parser fixtures that catch a relevant integration behavior.
