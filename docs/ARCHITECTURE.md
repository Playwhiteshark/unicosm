# Architecture

UCL Study Connector is a **thin local MCP composition and policy layer**. Provider systems remain authoritative; the parent runtime owns the approved tool surface, routing, security boundaries, provenance and disposable local derivations.

## Runtime

- Node.js 20+
- TypeScript
- MCP TypeScript SDK v2
- stdio parent server
- provider-specific child processes/libraries where reuse is stronger than custom code

The implementation is intentionally mixed-language where useful: Primo is a Python child through `uvx`; Moodle/browser/document/cache handling is local Node/TypeScript.

The hosted runtime may also start a local SOCKS5 listener backed by the relay's `EgressTunnel` Durable Object and an outbound-connected Raspberry Pi agent. Only reviewed HTTPS host suffixes and port 443 use that path; all other traffic remains direct. The tunnel forwards opaque TCP bytes, so browser-to-provider TLS and the existing provider/session boundaries are unchanged. See `docs/HOME-EGRESS.md`.

## Process topology

```text
MCP client / assistant
        |
        | stdio
        v
UCL Study Connector
(TypeScript, MCP v2)
        |
        +-- Moodle ----------------------------------------------+
        |                                                       |
        |   preferred UCL transport                             |
        |      provider-scoped Playwright state                 |
        |      normal UCL/Microsoft SSO                         |
        |      authenticated Moodle browser AJAX/state          |
        |                                                       |
        |   optional token transport                            |
        |      moodle-mcp@0.2.0 child MCP                       |
        |                                                       |
        |   explicit selected document                          |
        |      -> officeparser                                  |
        |      -> disposable extracted-document cache           |
        |                                                       |
        +-- local document_search (cache only; no provider I/O) |
        +-- UCL Explore / Primo -> pinned primo-mcp-server ------+
        +-- ReadingLists@UCL -> public Talis HTTP
        +-- UCL Discovery -> public record/OA-file HTTP
```

## Public MCP boundary

```text
connector_status

document_cache_status
document_search

moodle_status
moodle_courses
moodle_course_outline
moodle_course_grades
moodle_quiz_results
moodle_resources
moodle_fetch_resource
moodle_read_resource
moodle_recordings
moodle_recording_transcript

reading_list_for_module
reading_list_items

library_search
library_record
library_suggest
library_cite

ucl_discovery_record
ucl_discovery_fetch_open_file
```

There is no generic browser automation tool, generic URL fetcher, generic child-MCP proxy, provider write surface or MCP cache-delete tool. Cache reset is an explicit local CLI operation.

## Moodle provider routing

`MoodleProvider` chooses transport as follows:

1. if a genuine `UCL_MOODLE_TOKEN` is configured, use the existing `moodle-mcp` child;
2. otherwise, if dedicated browser authentication state exists, use `BrowserMoodleClient`;
3. otherwise return an authentication/setup error pointing to `npm run auth:moodle-browser`.

The token path is retained for future compatibility; the real UCL deployment is currently proven through the browser-session path.

## Proven UCL browser-session transport

Runtime restores Moodle-scoped local state lazily. Interactive SSO is performed only by the explicit headed `src/auth/moodle-browser.ts` command. Routine Windows assistant calls default to headless Edge; hosted Linux uses headed Chromium under Xvfb.

The real UCL account has proven:

```text
moodle_status / moodle_courses
  -> core_course_get_enrolled_courses_by_timeline_classification

moodle_course_outline / moodle_resources
  -> core_courseformat_get_state
```

Grades are not available through browser AJAX: Moodle registers `gradereport_user_get_grade_items`, `gradereport_user_get_grades_table` and `gradereport_overview_get_course_grades` for the official mobile service only, without `ajax` enabled. `moodle_course_grades` therefore reads the same rendered user report a student sees (see "Moodle grades" below).

`core_courseformat_get_state` supplies ordered section/course-module state. UCL serializes some IDs as numeric strings, which the connector normalizes strictly.

When Cloudflare blocks the AJAX state endpoint, the browser transport enumerates the real section numbers and IDs from the course page/course index, then reads those section pages without assuming contiguous numbering. Sequential probing continues across gaps and accepts a page only when its explicit section number matches the requested number, so Moodle redirects to section zero are treated as absence rather than course termination. Empty, unready, or browser-check pages receive one full-load retry. If any known section remains unverifiable, `moodle_course_outline` and `moodle_resources` return the verified data with an `incomplete` object naming the affected section numbers; that partial state is not stored in the normal ten-minute page-state cache.

Both the AJAX and page paths retain every visible course module referenced by a section, including Page, URL, Book, Folder, Assignment, Label, and LTI/Panopto links. Because `core_courseformat_get_state` omits Label/Text-and-media bodies, successful AJAX state is enriched by a paced rendered course-page snapshot. In one-section-per-page mode, unresolved labels are grouped by section and the browser fetches only those rendered sections—first through Moodle 4.4+'s `course/section.php?id=<sectionId>`, then through `course/view.php?id=<courseId>&section=<number>` if needed. Each returned page must identify the requested section. Course and per-section snapshots share the ten-minute cache, so enrichment never makes one request per label. Only sections whose labels remain unresolved are reported incomplete.

UCL's own page may call `core_course_get_contents`, but direct connector use failed on the tested surface; it is not the connector's structure dependency.

Earlier real testing proved one restored state in headed Edge but not headless Edge. The Windows unattended default nevertheless remains headless so a routine call can never open visible authentication UI; it must fail clearly when the state is expired or incompatible. The intended always-available runtime is headed Linux Chromium under Xvfb on the hosted companion.

Both browser providers share a lazy idle lifecycle. Active operations hold a lease; after 120 seconds idle, only the browser/context/page are closed. A new operation waits for an in-progress close before reopening from saved provider state. Moodle file capabilities and document-cache records remain in the connector process.

## Browser file IDs and selected-file flow

`moodle_resources` is metadata-only. Visible Moodle Resource and Page activities, Folder files, and same-host `pluginfile.php` files embedded in rendered Labels receive random process-local file IDs with a one-hour TTL. Embedded activity/external anchors remain ordinary links and duplicate URLs are removed.

```text
core_courseformat_get_state
 -> visible Resource/Page activity or rendered Label/Folder file metadata
 -> random opaque fileId
 -> MCP client explicitly selects fileId
 -> fresh course-state revalidation
 -> current same-host activity or normalized embedded-file URL
 -> normal authenticated browser navigation
 -> browser-authorized HTTPS final document response
 -> internal final-file byte retrieval
 -> raw MCP resource OR extraction
```

Important trust boundary:

- Resource/Page/Folder starting activities must be current HTTPS Moodle activities on the configured UCL Moodle host;
- rendered Label files must still be present as same-host `pluginfile.php` links in the current normalized course state;
- Page activities return bounded rendered text; their embedded links are never followed during a read;
- UCL may redirect that activity to a different HTTPS document-serving host;
- that final host is accepted only after the authenticated browser reaches it from the selected/revalidated Moodle activity;
- final private/authenticated file URLs are never returned to clients or persisted in the document cache;
- raw selected downloads are capped at 50 MB;
- local document extraction has a separate 30 MB input limit.

File IDs are capability handles only inside the running connector. They do not survive restart and are not persisted to the local search cache.

## Selected-document extraction

`src/documents/extract.ts` converts one explicitly selected provider download into bounded model-friendly text.

```text
selected resource bytes/text
 -> compute source SHA-256
 -> enforce extraction input limits
 -> officeparser where binary format is supported
 -> Markdown/plain text
 -> enforce 750,000-character extraction-output limit
```

Supported initial formats include PDF, PPTX, DOCX, XLSX, OpenDocument, RTF and EPUB where supported by `officeparser`.

OCR, attachment extraction, slide-master output and raw XML retention are disabled.

## Disposable document cache

`src/cache/document-cache.ts` is a file-backed local derivation store. Default root:

```text
.local/document-cache/
```

A browser-session Moodle document enters this layer **only after** `moodle_read_resource` was explicitly invoked and extraction succeeded.

Stable source identity uses the module for Resource/Page activities and appends a non-secret in-module path for Folder/Label files:

```text
moodle:course:<courseId>:module:<moduleId>
moodle:course:<courseId>:module:<moduleId>:file:<path>
```

The provider retains non-secret course/module/section metadata associated with the transient fileId and passes that provenance to the cache after a successful read. Authenticated URLs, fileIds, cookies, sesskeys and raw document bytes are not part of cache records.

Record data includes extracted text, extraction format, MIME/title, source SHA-256, cached timestamp, truncation state and stable provenance.

### Invalidation

The proven UCL course-format state does not expose a reliable resource modified timestamp. Therefore:

```text
explicit re-read
 -> download current selected source
 -> SHA-256 original bytes/text
 -> same sourceKey + unchanged derivation => unchanged
 -> same sourceKey + changed hash/text/format => overwrite derivation
```

`document_search` never checks provider freshness. It searches the local derivation exactly as cached; provider-side changes are observed on a later explicit re-read.

A cache write failure cannot fail the authoritative document read. Corrupt/unreadable individual cache records are ignored during search because the cache is disposable.

## Lexical retrieval

`document_search` builds an in-memory search view over the current file-backed records at call time:

```text
cached extracted records
 -> heading/size-based chunks
 -> local tokenization
 -> BM25-style term score
 -> title + heading boosts
 -> bounded snippets
 -> ranked source-attributed matches
```

Optional filters currently include provider and Moodle course ID. No vectors, embedding service, cloud index or background watcher are required.

Reset is local-only:

```powershell
npm run cache:clear
```

See `docs/CACHE.md` for lifecycle details.

## Token/Web Services transport

When a genuine token is explicitly configured, `moodle-mcp@0.2.0` is launched locally:

```text
moodle_status          -> moodle_get_site_info
moodle_courses         -> moodle_list_courses
moodle_course_outline  -> moodle_get_course
moodle_resources       -> moodle_list_resources
moodle_fetch_resource  -> moodle_download_file
moodle_read_resource   -> moodle_download_file -> officeparser
```

The upstream package's broader assignment/grade/calendar/forum/etc. tools remain hidden; `moodle_course_grades` is browser-session only and reports an unsupported-transport error here. The current cache deliberately does not infer a persistent source identity from the optional token transport until its real upstream resource identity is verified.

The RSS token visible in UCL Moodle is never accepted as a Web Services token substitute.

## Authentication state

- `.env`: local config/token values; gitignored.
- `.local/moodle-browser-profile`: credential-equivalent browser state; gitignored.
- `.local/moodle-browser-storage-state.json`: reusable Moodle-scoped auth state; gitignored.
- `.local/moodle-browser-report.json`: sanitized diagnostic report.
- Moodle sesskey: browser page/context only; never returned.
- opaque Moodle browser fileId: short-lived process-local handle; never cached.
- `.local/document-cache`: derived extracted text/provenance; disposable and gitignored.
- `.local/companion-windows`: PID/timestamp plus sanitized companion logs for the optional on-demand Windows launcher; gitignored.

Removing both browser auth artifacts causes a clean auth-required failure. Fresh normal UCL/Microsoft SSO and subsequent MCP recovery have been proven on the real account.

## Other provider boundaries

### UCL Explore / Primo

`PrimoProvider` launches the pinned `geheharidas/primo-mcp-server` through `uvx` using UCL's public Primo endpoint/view. No UCL user credential is supplied.

### ReadingLists@UCL

The adapter uses public Talis module-to-list linking and selected-list export against `https://ucl.rl.talis.com` (override with `UCL_READING_LISTS_BASE_URL`). The old `readinglists.ucl.ac.uk` vanity host no longer completes a TLS handshake (observed 23 November 2026), but Talis still returns list URIs on it and Moodle links lists as `rl.talis.com/3/ucl/lists/<id>`; both forms are rewritten onto the base host, and any other host is refused. UCL's module endpoint returns an RDF/JSON graph rather than a flat `{listUri: title}` map; the adapter accepts either and reports each list's title, time period (title, slug, active) and last-published date, current-year lists first. Network failures include their underlying cause (for example a TLS or DNS error code) with URL parameters redacted.

### Panopto recordings

`moodle_recordings` finds the course's Panopto embed from the activity list (without the rendered-page label scrape), opens its section so Moodle's LTI launch signs the browser in to Panopto, and lists sessions from the embed frame. The listing is cached for 10 minutes, and transcripts are fetched directly from the Panopto origin with the browser context's cookies instead of reloading the embed. MCP clients abandon a call after about 60 s, so one call waits at most 45 s; a slower listing returns a "still loading, call again" message and continues as one shared job (capped at 2 minutes) that the retry joins. Cloud Run throttles CPU between requests, so the retry is what carries a slow job forward. Stage timings are logged to stderr as `[panopto] ...`.

### Moodle grades

`moodle_course_grades(courseId)` first checks the ID against the enrolled-course list (the same call as `moodle_courses`) and refuses anything else, so it cannot be pointed at an arbitrary course, user or URL. It then makes one paced load of `/grade/report/user/index.php?id=<courseId>` in the dedicated session, waits out a Cloudflare check like other page reads, and treats a redirect to `/login/` or a page without a Moodle session as an authentication failure (the hosted runtime turns that into its usual sign-in link). A redirect away from the report, or a page without `table.user-grade`, returns `status: "unavailable"` with Moodle's own notice text rather than an empty report.

`src/moodle/grades.ts` splits the work in two. A self-contained in-page extractor copies the report table into a plain snapshot: per row, each cell's `column-*` name, classes, `id`/`headers` attributes and visible text lines, plus the item name, type label, icon title and activity link. A pure parser then builds the result from that snapshot, so the interpretation is covered by fixtures without a browser. It relies on Moodle core's user-report markup (4.1–4.5). Each cell carries a `column-<name>` class, and the item-name cell carries `levelN` plus `category`, `item`, or `baggt`/`baggb` (totals). Row IDs have the form `row_<gradeItemId>_<userId>` / `cat_<categoryId>_<userId>`, and value cells have `headers="cat_<categoryId>_…"`.

The result lists categories (with their names from the top level down, course root omitted) and items in report order. Each item has its kind (activity, manual, calculated, outcome, category total, course total), activity type from a same-site `/mod/<type>/view.php` link (rebuilt with only `id`), and these fields where the report shows them: weight (with Moodle's excluded/dropped/empty hint), grade, range, percentage, letter, rank, average, contribution to course total, and released feedback text. Grade state keeps Moodle's distinctions: `graded` (numeric, including a real 0), `graded-text` (scale/letter), `not-shown` (Moodle's "-", which may mean not yet graded or not released), `hidden-until-release` ("Submitted on …") and `error`. Nothing is inferred about formative versus summative items or about running averages. Category names, weights and totals are returned exactly as shown, with fixed interpretation notes. Feedback is text only (bounded to 4,000 characters per item; feedback file links are dropped), and at most 400 rows are read. Truncation or unrecognised rows set `status: "partial"` with warnings. Moodle user IDs are parsed only to be discarded. Grades are never written to the document cache or logs.

Under tsx (local dev and tests) esbuild wraps inner named functions with an `__name` helper that does not exist in the page, so the client evaluates a no-op `__name` shim before the extractor. The tsc build needs no shim.

The report only contains what the gradebook shows students. Teachers often hide items, for example quiz exams, while the quiz page still shows the student's own result (issue #81, COMP0204 practical exams 1 and 2). So `moodle_course_grades` adds a `coverage` object. It takes the course's visible activities of usually-graded types (assign, quiz, lti, workshop, lesson, h5pactivity, scorm, turnitintooltwo, coursework) from `core_courseformat_get_state` and lists those with no report row (matched by activity link `id`) in `missingFromReport`. The note says a missing row is not a zero, and it points quizzes to `moodle_quiz_results`. If the activity list cannot be read, coverage is `unavailable` and the report is still returned. The parser also warns about any non-spacer row that has data but no item-name cell, so a markup change cannot silently drop grades.

On the token transport the tool returns a clear "not supported on this transport" error. The upstream `moodle-mcp` grade tools stay hidden.

### Moodle quiz results

`moodle_quiz_results(courseId, quizIds?)` checks the course against the enrolled list. It then accepts only quiz activities that are visible in that course's state; any other ID is refused with the list of unknown IDs. Without `quizIds` it reads the course's visible quizzes, at most 10 per call with a warning when there are more. Each quiz is one paced, Cloudflare-aware load of `/mod/quiz/view.php?id=<cmid>` through the same session checks as the grade report. Moodle's student quiz services (`mod_quiz_get_user_attempts`, `mod_quiz_get_user_best_grade`, `mod_quiz_get_quizzes_by_courses`) are mobile-service only, without `ajax`. The tool never follows start, continue, submit or review links. A review page can contain question content, and starting an attempt would change state.

`src/moodle/quiz.ts` uses the same extractor/parser split as the grade report. It reads:

- the `#feedback` result box: "Your final grade for this quiz is X/Y.", or "<grading method>: X / Y." while more attempts are allowed, plus overall feedback, the gradebook comment and any override notice;
- `.quizinfo` lines: attempts allowed and grading method;
- the attempt summary, either the pre-4.4 `table.quizattemptsummary`, with columns mapped from header text such as "Marks / 15.00", or the 4.4+ attempt cards with `table.quizreviewsummary` rows (Status, Completed, Marks, Grade).

Each quiz gets one status:

- `graded`: Moodle shows a grade, including a real 0;
- `not-released`: finished attempts exist, but the grade is withheld or awaits manual grading;
- `in-progress`;
- `no-attempts`;
- `unavailable`: a redirect or restriction, reported with Moodle's notice.

`quizGrade` is the quiz page's own grade under its grading method. The result does not override the gradebook, and it notes that mock and practice quizzes may not count towards the module. A page that fails for a non-session reason marks only that quiz `unavailable`. Authentication and Cloudflare failures abort the call, so the hosted runtime can return its sign-in link. Review links, attempt IDs and question content are never returned.

### UCL Discovery

Broad scholarly discovery starts with Primo. The Discovery adapter handles a known public repository record and one explicitly selected same-host OA file; it is not a generic URL fetcher.

## Metadata versus content

Provider discovery/structure and full content remain separate:

- course/resource tools enumerate metadata first;
- only explicit fetch/read tools transfer selected full content;
- successful explicit reads may create local derived cache entries;
- `document_search` searches only that already-derived local corpus;
- no cache/search action silently expands the provider fetch set.

## Repository shape

```text
src/
├── index.ts
├── config.ts
├── auth/
├── cache/
│   ├── document-cache.ts
│   ├── tools.ts
│   └── clear.ts
├── documents/
│   └── extract.ts
├── moodle/
│   └── browser-client.ts
├── mcp/
│   └── child.ts
└── providers/
    ├── moodle.ts
    ├── primo.ts
    ├── talis.ts
    └── discovery.ts
```
