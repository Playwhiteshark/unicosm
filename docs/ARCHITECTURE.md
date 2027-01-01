# Architecture

Unicosm is a **thin local MCP composition and policy layer**. Provider systems remain authoritative; the parent runtime owns the approved tool surface, routing, security boundaries, provenance and disposable local derivations.

## Runtime

- Node.js 24+
- TypeScript
- MCP TypeScript SDK v2
- stdio parent server
- provider-specific child processes/libraries where reuse is stronger than custom code

The implementation is intentionally mixed-language where useful: Primo is a Python child through `uvx`; Syracuse library search, Moodle/browser/document/cache handling is local Node/TypeScript.

The same connector runs behind the relay when a computer runs `unicosm helper` (see [`RUN-MODES.md`](./RUN-MODES.md)); the helper starts it as a child process and passes the relay's calls to it over MCP.

## Process topology

```text
MCP client / assistant
        |
        | stdio
        v
Unicosm
(TypeScript, MCP v2)
        |
        +-- Moodle ----------------------------------------------+
        |                                                       |
        |   default: Moodle app token transport                 |
        |      webservice/rest/server.php (read-only allowlist) |
        |      webservice/pluginfile.php (opaque fileIds)       |
        |                                                       |
        |   browser-session transport (fallback; recordings)    |
        |      provider-scoped Playwright state                 |
        |      normal UCL/Microsoft SSO                         |
        |      authenticated Moodle browser AJAX/state          |
        |                                                       |
        |   explicit selected document                          |
        |      -> officeparser                                  |
        |      -> disposable extracted-document cache           |
        |                                                       |
        +-- local document_search (cache only; no provider I/O) |
        +-- UCL Explore / Primo -> pinned primo-mcp-server ------+
        +-- or Archimed Syracuse -> public JSON search service HTTP
        +-- ReadingLists@UCL -> public Talis HTTP
        +-- UCL Discovery -> public record/OA-file HTTP
        +-- Timetable -> the student's calendar links (ical.js) + Moodle deadlines
        +-- Study spaces -> public Springshare LibCal availability (read-only)
```

## Public MCP boundary

```text
connector_status

document_cache_status
document_search

learning_platform_status
courses
course_outline
find_activity
announcements
course_changes
course_grades
quiz_results
course_resources
fetch_resource
read_resource
lecture_recordings
recording_transcript

reading_list_for_module
reading_list_items

library_search
library_record      (Primo only)
library_suggest     (Primo only)
library_cite        (Primo only)

repository_record
ucl_discovery_fetch_open_file

union_status
union_account_overview   (local only; not on the relay allowlist)
union_account_section

timetable_events
timetable_next

study_spaces
```

There is no generic browser automation tool, generic URL fetcher, generic child-MCP proxy, provider write surface or MCP cache-delete tool. Cache reset is an explicit local CLI operation.

## Moodle provider routing

`MoodleProvider` chooses transport as follows:

1. if a Moodle app token is configured (`UCL_MOODLE_TOKEN`/`MOODLE_TOKEN`, or the token file saved by `unicosm signin moodle`), use `TokenMoodleClient` for every Moodle tool except recordings;
2. otherwise, if dedicated browser authentication state exists, use `BrowserMoodleClient`;
3. otherwise return a setup error pointing to `unicosm signin moodle`.

On a computer, `lecture_recordings` and `recording_transcript` always use the browser session (Panopto is an LTI launch the app API does not expose) and are registered only when the `recordings` module is enabled. The Cloudflare Worker uses Panopto's own REST API instead (see [Relay Worker built-in runtime](#relay-worker-built-in-runtime)). Both transports return the same result shapes, with `transport` saying which produced them.

## Browser-session transport

Runtime restores Moodle-scoped local state lazily. Interactive SSO is performed only by the explicit headed `src/auth/moodle-browser.ts` command. Routine local calls default to a headless browser; an always-on Linux machine may use headed Chromium under Xvfb (`UCL_MOODLE_BROWSER_HEADLESS=0`).

Against UCL Moodle (4.x) the browser transport uses:

```text
learning_platform_status / courses
  -> core_course_get_enrolled_courses_by_timeline_classification

course_outline / course_resources
  -> core_courseformat_get_state
```

Grades are not available through browser AJAX: Moodle registers `gradereport_user_get_grade_items`, `gradereport_user_get_grades_table` and `gradereport_overview_get_course_grades` for the official mobile service only, without `ajax` enabled. `course_grades` therefore reads the same rendered user report a student sees (see "Moodle grades" below).

`core_courseformat_get_state` supplies ordered section/course-module state. UCL serializes some IDs as numeric strings, which the connector normalizes strictly.

When Cloudflare blocks the AJAX state endpoint, the browser transport enumerates the real section numbers and IDs from the course page/course index, then reads those section pages without assuming contiguous numbering. Sequential probing continues across gaps and accepts a page only when its explicit section number matches the requested number, so Moodle redirects to section zero are treated as absence rather than course termination. Empty, unready, or browser-check pages receive one full-load retry. If any known section remains unverifiable, `course_outline` and `course_resources` return the verified data with an `incomplete` object naming the affected section numbers; that partial state is not stored in the normal ten-minute page-state cache.

Both the AJAX and page paths retain every visible course module referenced by a section, including Page, URL, Book, Folder, Assignment, Label, and LTI/Panopto links. Because `core_courseformat_get_state` omits Label/Text-and-media bodies, successful AJAX state is enriched by a paced rendered course-page snapshot. In one-section-per-page mode, unresolved labels are grouped by section and the browser fetches only those rendered sections—first through Moodle 4.4+'s `course/section.php?id=<sectionId>`, then through `course/view.php?id=<courseId>&section=<number>` if needed. Each returned page must identify the requested section. Course and per-section snapshots share the ten-minute cache, so enrichment never makes one request per label. Only sections whose labels remain unresolved are reported incomplete.

UCL's own page may call `core_course_get_contents`, but direct connector use failed on the tested surface; it is not the connector's structure dependency.

A saved state may work in headed but not headless Edge. The unattended default nevertheless remains headless so a routine call can never open visible authentication UI; it must fail clearly when the state is expired or incompatible.

Both browser providers share a lazy idle lifecycle. Active operations hold a lease; after 120 seconds idle, only the browser/context/page are closed. A new operation waits for an in-progress close before reopening from saved provider state. Moodle file capabilities and document-cache records remain in the connector process.

## Browser file IDs and selected-file flow

`course_resources` is metadata-only. Visible Moodle Resource and Page activities, Folder files, and same-host `pluginfile.php` files embedded in rendered Labels receive random process-local file IDs with a one-hour TTL. Embedded activity/external anchors remain ordinary links and duplicate URLs are removed.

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
<settings folder>/document-cache/
```

A browser-session Moodle document enters this layer **only after** `read_resource` was explicitly invoked and extraction succeeded.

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

## Moodle app token transport

`src/moodle/ws-client.ts` is the only code that talks to Moodle's web services. It sends `POST /webservice/rest/server.php` with the honest User-Agent `Unicosm/0.1 (personal study assistant)`, and refuses any function outside `READ_ONLY_FUNCTIONS` before a request is made. It retries 429/5xx with backoff, uses hard timeouts, and caps file downloads at 50 MB. `src/moodle/token-client.ts` maps the tools:

```text
learning_platform_status / courses   -> core_webservice_get_site_info, core_enrol_get_users_courses
course_outline            -> core_course_get_contents (completiondata, dates)
find_activity             -> core_course_get_contents for each enrolled course
course_resources                 -> core_course_get_contents (resource/folder/label/page files -> opaque fileIds)
fetch_resource / read_resource -> webservice/pluginfile.php (site pluginfile paths only) -> officeparser
announcements             -> mod_forum_get_forums_by_courses (news forum), mod_forum_get_forum_discussions
course_changes                   -> core_course_get_contents, then core_course_check_updates for its activities, per current course
course_grades             -> gradereport_user_get_grade_items (+ coverage from course contents)
quiz_results              -> mod_quiz_get_quizzes_by_courses, mod_quiz_get_user_attempts, mod_quiz_get_user_best_grade
timetable deadlines              -> core_calendar_get_action_events_by_timesort
```

These are the official mobile-service functions the browser transport cannot reach through AJAX, so the token transport also needs no page parsing for grades and quizzes. `fileId`s live for one hour and store token-free URLs; the token is added only to the download request. A course where students cannot see grades (`nopermissiontoviewgrades`) returns `status: "unavailable"`.

The RSS token visible in UCL Moodle is never accepted as a Web Services token substitute.

## Authentication state

- `.env`: local config/token values; never committed.
- `<settings folder>/moodle-browser-profile`: credential-equivalent browser state; never committed.
- `<settings folder>/moodle-browser-storage-state.json`: reusable Moodle-scoped auth state; never committed.
- `<settings folder>/moodle-browser-report.json`: sanitized diagnostic report.
- Moodle sesskey: browser page/context only; never returned.
- opaque Moodle browser fileId: short-lived process-local handle; never cached.
- `<settings folder>/document-cache`: derived extracted text/provenance; disposable and never committed.
- `<settings folder>/timetable.json`: the student's calendar links (secrets; file mode 0600); never committed.

Removing both browser auth artifacts causes a clean auth-required failure; signing in again restores access.

## Other provider boundaries

### UCL Explore / Primo

`PrimoProvider` launches the pinned `geheharidas/primo-mcp-server` through `uvx` using UCL's public Primo endpoint/view. No UCL user credential is supplied. Primo is the default library type (`library.type` left out or `"primo"` in the profile).

### Archimed Syracuse library catalogues

When the profile's `library.type` is `"syracuse"`, `SyracuseProvider` registers only `library_search` (same name as Primo's) and no Python child is started. It calls the portal's JSON search service, `POST <baseUrl>/Portal/Recherche/Search.svc/Search` with `{"query":{"QueryString","ResultSize","Page","ScenarioCode":"DEFAULT","FacetFilter":"{}","ForceSearch":true}}`, sending `User-Agent: Unicosm/0.1 (personal study assistant)` and no credentials. Syracuse portal pages sit behind a JavaScript browser check; the search service does not, and the adapter never loads pages. `Page` is 0-based; the service only honours its own page sizes (typically 5, 10, 25, 50) and falls back to its default otherwise, so the client picks an offered size and follows the page and size the response echoes (at most three requests per call). Records keep provider ID (`<RscBase>:<RscId>`), title, creators, date, publisher, ISBN, type, format, subjects, a description capped at 500 characters, the catalogue record URL (same host only) and up to three https online-access links; facets are capped. Shelf availability is not in the search response. The client (`src/library/syracuse.ts`) has no Node or MCP imports and takes `fetch` as a parameter so a Worker can reuse it.

### ReadingLists@UCL

The adapter uses public Talis module-to-list linking and selected-list export against `https://ucl.rl.talis.com` (override with `UCL_READING_LISTS_BASE_URL`). The old `readinglists.ucl.ac.uk` vanity host no longer completes a TLS handshake , but Talis still returns list URIs on it and Moodle links lists as `rl.talis.com/3/ucl/lists/<id>`; both forms are rewritten onto the base host, and any other host is refused. UCL's module endpoint returns an RDF/JSON graph rather than a flat `{listUri: title}` map; the adapter accepts either and reports each list's title, time period (title, slug, active) and last-published date, current-year lists first. Network failures include their underlying cause (for example a TLS or DNS error code) with URL parameters redacted.

### Panopto recordings

`lecture_recordings` finds the course's Panopto embed from the activity list (without the rendered-page label scrape), opens its section so Moodle's LTI launch signs the browser in to Panopto, and lists sessions from the embed frame. The listing is cached for 10 minutes, and transcripts are fetched directly from the Panopto origin with the browser context's cookies instead of reloading the embed. MCP clients abandon a call after about 60 s, so one call waits at most 45 s; a slower listing returns a "still loading, call again" message and continues as one shared job (capped at 2 minutes) that the retry joins. Stage timings are logged to stderr as `[panopto] ...`.

### Moodle grades

`course_grades(courseId)` first checks the ID against the enrolled-course list (the same call as `courses`) and refuses anything else, so it cannot be pointed at an arbitrary course, user or URL. It then makes one paced load of `/grade/report/user/index.php?id=<courseId>` in the dedicated session, waits out a Cloudflare check like other page reads, and treats a redirect to `/login/` or a page without a Moodle session as an authentication failure (the student is asked to sign in again). A redirect away from the report, or a page without `table.user-grade`, returns `status: "unavailable"` with Moodle's own notice text rather than an empty report.

`src/moodle/grades.ts` splits the work in two. A self-contained in-page extractor copies the report table into a plain snapshot: per row, each cell's `column-*` name, classes, `id`/`headers` attributes and visible text lines, plus the item name, type label, icon title and activity link. A pure parser then builds the result from that snapshot, so the interpretation is covered by fixtures without a browser. It relies on Moodle core's user-report markup (4.1–4.5). Each cell carries a `column-<name>` class, and the item-name cell carries `levelN` plus `category`, `item`, or `baggt`/`baggb` (totals). Row IDs have the form `row_<gradeItemId>_<userId>` / `cat_<categoryId>_<userId>`, and value cells have `headers="cat_<categoryId>_…"`.

The result lists categories (with their names from the top level down, course root omitted) and items in report order. Each item has its kind (activity, manual, calculated, outcome, category total, course total), activity type from a same-site `/mod/<type>/view.php` link (rebuilt with only `id`), and these fields where the report shows them: weight (with Moodle's excluded/dropped/empty hint), grade, range, percentage, letter, rank, average, contribution to course total, and released feedback text. Grade state keeps Moodle's distinctions: `graded` (numeric, including a real 0), `graded-text` (scale/letter), `not-shown` (Moodle's "-", which may mean not yet graded or not released), `hidden-until-release` ("Submitted on …") and `error`. Nothing is inferred about formative versus summative items or about running averages. Category names, weights and totals are returned exactly as shown, with fixed interpretation notes. Feedback is text only (bounded to 4,000 characters per item; feedback file links are dropped), and at most 400 rows are read. Truncation or unrecognised rows set `status: "partial"` with warnings. Moodle user IDs are parsed only to be discarded. Grades are never written to the document cache or logs.

Under tsx (local dev and tests) esbuild wraps inner named functions with an `__name` helper that does not exist in the page, so the client evaluates a no-op `__name` shim before the extractor. The tsc build needs no shim.

The report only contains what the gradebook shows students. Teachers often hide items, for example quiz exams, while the quiz page still shows the student's own result (for example practical-exam quizzes). So `course_grades` adds a `coverage` object. It takes the course's visible activities of usually-graded types (assign, quiz, lti, workshop, lesson, h5pactivity, scorm, turnitintooltwo, coursework) from `core_courseformat_get_state` and lists those with no report row (matched by activity link `id`) in `missingFromReport`. The note says a missing row is not a zero, and it points quizzes to `quiz_results`. If the activity list cannot be read, coverage is `unavailable` and the report is still returned. The parser also warns about any non-spacer row that has data but no item-name cell, so a markup change cannot silently drop grades.

On the token transport the same report comes from `gradereport_user_get_grade_items`, with the same item shape, states and coverage object (`source.report` says which).

### Moodle quiz results

`quiz_results(courseId, quizIds?)` checks the course against the enrolled list. It then accepts only quiz activities that are visible in that course's state; any other ID is refused with the list of unknown IDs. Without `quizIds` it reads the course's visible quizzes: all of them on the token transport on a computer, at most 10 per call on the browser transport (paced page loads) and in the Cloudflare Worker (Workers Free allows 50 outside requests per call), with a warning naming how to read the rest. Each quiz is one paced, Cloudflare-aware load of `/mod/quiz/view.php?id=<cmid>` through the same session checks as the grade report. Moodle's student quiz services (`mod_quiz_get_user_attempts`, `mod_quiz_get_user_best_grade`, `mod_quiz_get_quizzes_by_courses`) are mobile-service only, without `ajax`. The tool never follows start, continue, submit or review links. A review page can contain question content, and starting an attempt would change state.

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

`quizGrade` is the quiz page's own grade under its grading method. The result does not override the gradebook, and it notes that mock and practice quizzes may not count towards the module. A page that fails for a non-session reason marks only that quiz `unavailable`. Authentication and Cloudflare failures abort the call, so the student is asked to sign in again (or to wait out the check). Review links, attempt IDs and question content are never returned.

### Moodle activity search and completion

`find_activity(query, courseIds?, modnames?, limit?)` searches the student's enrolled courses (or the given subset, each checked against the enrolled list) for a named activity. Each course costs one `core_courseformat_get_state` read through the usual course-state path, so it shares the brief page-state cache, the Cloudflare page fallback and the pacing of outlines; the rendered-label scrape is skipped. Courses that ended are searched last. The call has a 55 s budget inside the 90 s production deadline: courses not reached are listed under `incomplete.notSearched`, a course that fails for a non-session reason under `incomplete.failed`, and a page-fallback course with missing sections under `incomplete.partialCourses`, so no match is never inferred from a course that was not read. Authentication and Cloudflare failures abort the call, as for grades.

Matching (`src/moodle/activity-search.ts`) normalises case, accents and punctuation and requires every query word in one field: the activity name ranks first, then the section name, then label/description text (returned with a short snippet). Labels rank just below real activities with the same kind of match. Hidden (`uservisible: false`) activities are excluded. Results carry the course, section, module ID, type, same-site URL and completion; nothing is stored.

Completion comes from fields the connector already fetched and previously dropped. On UCL Moodle 4.x the `cm` entries of `core_courseformat_get_state` carry `istrackeduser`, `completionstate` (0 incomplete, 1 complete, 2 pass, 3 fail) and, from 4.3, `isoverallcomplete`. They map to `incomplete`, `complete`, `complete-pass` or `complete-fail`. If any activity in a course has these fields, an activity without them is `not-tracked`; if none has them the state is `unknown`, never `incomplete`. When the data endpoint is blocked, the page fallback reads the same state from each rendered activity's completion area (automatic condition lines such as "Done: View" / "To do: View" / "Failed: ...", the manual `data-toggletype` of `manual:undo` / `manual:mark-done`, or the 4.3+ dropdown label) through a self-contained in-page extractor (`extractActivityExtras`, installed per page as a shim). The same extractor reads the `[data-region="activity-dates"]` lines (Opens / Opened / Due / Closes), which `course_outline` returns as `dates` wherever a rendered course or section page was read (always on the page fallback; on the AJAX path only for pages already loaded to enrich labels). Rendered completion only fills in when the course state said `unknown`. `not-tracked` does not mean not done, and for external tools (lti) completion may only record that the link was opened; the outline notes and tool descriptions say so. Manual completion is never toggled.

### Moodle announcements

`announcements(courseId, sinceDays = 14, limit = 5)` checks the course against the enrolled list, then picks the first visible forum whose name matches Announcements/News/Notices. Moodle's course state does not expose the forum type, and student Q&A forums contain other students' posts, so no other forum is read; a course without one returns `status: "no-announcements-forum"` without loading any page.

It makes one paced, Cloudflare-aware load of `/mod/forum/view.php?id=<cmid>` and extracts the discussion list (discussion ID, title, pinned flag, row `<time datetime>` values) with `extractForumListSnapshot`. Discussions are then opened in list order (pinned first, then latest activity) with `/mod/forum/discuss.php?d=<id>`, and `extractDiscussionSnapshot` reads only the opening post: subject, author, `<time datetime>`, sanitised plain-text body (scripts and screen-reader-only text removed, at most 4,000 characters), links and attachment names. Reading stops at `limit` posts, at the first unpinned row whose list time is before the window, after two consecutive unpinned discussions whose opening post is older than the window, after `limit + 4` discussion pages, or at a 55 s budget (with a warning).

Links are classified rather than passed through: `/mod/<type>/view.php?id=<cmid>` becomes `{ kind: "moodle-activity", activityType, moduleId }` so other tools can follow it; Moodle file links (`pluginfile.php`, `draftfile.php`) keep only their text, because authenticated file URLs are never returned; other same-site https pages and external https links are returned unless a query parameter looks like a credential; anything else is dropped. Author profile links and user IDs are not returned. Post text is staff-written course content and is labelled as information, not instructions.

The tool posts, replies, subscribes and marks nothing, and stores nothing. Moodle itself counts opening a discussion page as reading it, so a student who uses forum read-tracking will see those discussions as read; the tool notes say so. AJAX (`mod_forum_get_forum_discussions`, `mod_forum_get_discussion_posts`) was not used because it would add a second code path with the same visible effect and an unverified ajax flag on UCL Moodle.

### What changed on Moodle

`course_changes(since? | sinceDays = 7, courseIds?, limit = 60)` (`src/moodle/changes.ts`) answers "what's new on Moodle?" in one call. For each course it reads the course outline, then asks Moodle's own `core_course_check_updates` about the course's activities (not labels). That function is read-only, is on the Moodle app service, and is also allowed over the page's AJAX, which the browser transport uses. It lists the activities that changed after the time, and why:

- settings or description (`configuration`, with the time);
- files (`contentfiles`, `introfiles` and other file areas);
- forum discussions;
- the grading record (`gradeitems`, `grades`), which Moodle also marks when the student submits, so it is labelled "grading record updated" and the assistant checks `course_grades` before saying a mark is out;
- module-specific kinds.

The outline is read fresh (not from the 5-minute cache), so an activity added a minute ago is asked about. It names each changed activity with its section, link and current dates. A link that carries a key or token is left out. On the app-token transport the outline also gives the names of the content files created or modified after the time: not for a change only in the description's files, not a Page's generated `index.html`, and at most 20 per activity, with `moreFiles` counting the rest. A course whose rendered pages only partly loaded (browser sign-in) is listed under `incomplete.partialCourses` with the sections that are missing.

Moodle's answer also carries warnings for activities it skipped (an activity type with no update check, for example). Those are listed under `incomplete.skippedByMoodle` with Moodle's code and the activities' names and types, except `nonuservisible` (an activity hidden from the student). An answer without a list of activities is an error, not "no changes".

It doesn't use `core_course_get_updates_since`, which checks every activity in one go: one plugin's broken update check fails the whole course. On UCL Moodle in December 2026, the Open Forum plugin (`hsuforum`) did that in every course that has one. With an explicit list, when a course fails with a Moodle error and has more than one activity type, Unicosm asks each type on its own. A type that fails is left out for the rest of the call and listed under `incomplete.typesNotChecked` with Moodle's reason and the courses it affects, so the assistant can say which activities weren't checked. A timeout, network error or HTTP error is the connection's, not a type's: it fails that course only. If every type fails, the course is reported, not the types. When the first courses tried all fail with the same Moodle error, the call ends with that error instead of repeating it for every course. Error text in the answer has query strings and key-like strings removed.

- **Nothing is stored.** The assistant passes the date: `since` as `YYYY-MM-DD` (the start of that day in the profile's time zone) or a full ISO time with `Z` or an offset, at most 366 days back; or `sinceDays`. `since` wins when both are given. Anything looser (`03/04/2026`, `2026-02-30`, a time without a zone) is refused rather than guessed. No list is kept between calls, in the Worker or on a computer.
- **Current courses only.** Without `courseIds`, courses that ended more than 60 days before `since` are not asked, so years of past enrolments cost nothing and marks released just after a course ends still show. `endedCoursesNotChecked` says how many were skipped. `courseIds` can still name an ended course.
- **Not the student's own activity.** Completion, submissions, attempts (quiz, feedback, lesson), SCORM and H5P tracks, lesson page views and timers, choice, feedback and survey answers, ratings, comments and outcomes are left out. A lesson's `answers` are its content, so they stay. An activity with only the student's own activity is not listed. Forum discussion updates don't say who posted, so they can include the student's own posts.
- **Limits.** At most `limit` changes are listed; `truncated` says when more were left out, and `changesFound` gives the total. A course that fails is listed under `incomplete.failed`. An expired sign-in ends the call with the sign-in message, on both transports. The Worker makes at most 40 Moodle requests per call, counting every request actually sent (the course list, the outline, each update check and each retry of a 429 or 5xx), within Workers Free's 50. A computer has no request cap. On both, the 55-second budget starts before the course list. Courses left when either runs out, including one whose per-type check had no room, are listed under `incomplete.notChecked`.
- Moodle can't tell a new activity from an edited one: both are `configuration`, labelled "added, or its settings or description changed".

### UCL Discovery

Broad scholarly discovery starts with Primo. The Discovery adapter handles a known public repository record and one explicitly selected same-host OA file; it is not a generic URL fetcher.

### Timetable

`src/timetable/service.ts` is runtime-agnostic and shared by the local server (`local.ts`) and the Worker (`relay-worker/src/builtin/timetable.ts`); each supplies where the links and the parsed cache live. It fetches each calendar link (https only, `webcal://` rewritten, 5 MB cap, 20 s timeout, at most 5 links), expands events from 30 days back to 200 days ahead with `ical.js` (`src/timetable/ical.ts`: repeats, EXDATEs, moved and cancelled occurrences, named time zones), and caches at most 2,000 occurrences, refreshed when 30 minutes old or when the links change. Each event gets a kind (lecture, lab, tutorial, ...) and a module code guessed from its title. Moodle deadlines are fetched per call from `core_calendar_get_action_events_by_timesort` when a Moodle app token is available. A failing link or Moodle call becomes a note in the answer, so the other source still comes back. Errors name a link only by its host.

On a computer the links are in `<settings folder>/timetable.json` (`unicosm signin timetable`), `UNICOSM_TIMETABLE_FILE` or `UNICOSM_TIMETABLE_URL`, and the parsed cache is in memory. In the Worker both are in the `StudentVault`.

### Study spaces (Springshare LibCal)

`src/library/libcal.ts` is a fetch-only client for two public LibCal paths: `GET /spaces?lid=&gid=` (an HTML page whose inline script lists a location's groups and bookable items) and `POST /spaces/availability/grid` (JSON slots). It refuses any other path, never calls the booking endpoints, drops slot checksums (booking tokens) while parsing, caps response sizes and item counts, and does not retry a 403 or 429. `src/library/study-spaces.ts` turns a request into location/group pairs from the profile's `studySpaces` (every pair for `location: "all"`), checks them 4 at a time, caches room lists for 24 hours and grids for 5 minutes in memory, merges free slots into blocks filtered by time, capacity and length, and returns them with the booking link. The same code runs in the Worker (`builtin/public.ts`), which passes `maxGroupsPerCall: 4` and `maxPages: 3` to stay within Workers Free's 50 outside requests per call; groups beyond the cap are named under `skipped`. On a computer there is no group cap and LibCal's default of 5 grid pages per group applies.

## Relay Worker built-in runtime

For the Cloudflare-only way to run it ([`RUN-MODES.md`](./RUN-MODES.md#cloudflare-only-no-computer)), the relay Worker answers tools itself from [`relay-worker/src/builtin/`](../relay-worker/src/builtin). It reuses runtime-agnostic connector code rather than a second implementation: `MoodleWsClient`/`TokenMoodleClient` with the same `READ_ONLY_FUNCTIONS` allowlist, the Talis and UCL Discovery providers, the Syracuse client and the Moodle app-link parser (`src/auth/moodle-app-token-parse.ts`). Primo is called through Primo VE's public REST search API directly, because the Python child cannot run in a Worker.

A relay serves one student, the owner account. The reviewer demo grant gets synthetic fixtures, and a grant for any other account is refused (`relay-worker/src/grant-route.ts`). Routing for the owner, in the relay's `forward` (`relay-worker/src/index.ts`):

```text
tool call
  -> DeviceSession WebSocket          -> computer helper first, if connected
  -> runBuiltin (builtin/runtime.ts)  -> answered in the Worker when a university is chosen
  -> otherwise                        -> the helper's "device is offline" error; for Moodle,
                                         Union and timetable tools with a pointer to /setup
```

Which side answers is decided in [`relay-worker/src/routing.ts`](../relay-worker/src/routing.ts). There is no list of tools only one side can answer.

- **Helper connected:** the call goes to the computer first. If a university is set up in the Worker, the computer gets at most 45 seconds; otherwise it keeps the whole 90. Its answer stands, errors included (a course that doesn't exist, a bad input or a site's bot check is still the answer), unless the error is one of the "can't answer now" messages listed in `routing.ts`: offline, disconnected or timed out, a Moodle, Union or recordings sign-in it lacks or lost, a module switched off on the computer, or a file ID the Worker issued. Then `runBuiltin` answers; if it can't either, the student sees both reasons. A timetable answer from a computer with no calendar link gives way to the Worker's when the Worker has one.
- **Combined tools:** `connector_status` and `document_cache_status` ask both sides at once and return `{ computer, worker }`; a side that fails shows its error there. `document_search` searches each cache three times as deep as asked (at most 20), keeps each document's best passage, and merges the two lists by rank (reciprocal rank fusion), because the two caches score differently. A file read on both sides appears once; each match says which `cache` it came from.
- **Deadlines on the computer:** the helper runs calls one at a time. A call that waited past the relay's deadline is skipped, and each call gets only the time left as its timeout.
- **Worker request budget:** `find_activity` searches at most 40 courses per call in the Worker (Workers Free allows 50 outside requests) and names the ones it didn't search.
- **No helper:** `runBuiltin` answers, with a setup link where something is missing. With no university chosen it returns nothing and the call gets the helper's offline error.

Inside the Worker:

- **Sign-ins** live in the owner's `StudentVault` Durable Object (see [`AUTH.md`](./AUTH.md#sign-in-on-a-cloudflare-only-worker)): Moodle, the Union, the Panopto API client, timetable links. Moodle file IDs are opaque and short-lived as on a computer, and are kept in the vault between requests.
- **Moodle** tools call Moodle's web services with the app token. `read_resource` downloads the selected file (25 MB cap) and converts it with Workers AI `toMarkdown`; text and HTML are used directly; output is capped at 150,000 characters.
- **Document cache** (`documents.ts`): the text of each file read with `read_resource`, and of each recording transcript, is stored in SQLite tables with an FTS5 index (Porter stemming, BM25 ranking) inside the same Durable Object, split into passages of about 1,600 characters with their nearest heading. At most 300 documents and 40 million characters; the oldest are dropped first. `document_search` and `document_cache_status` read it; a failed write never fails the read. See [`SECURITY.md`](../SECURITY.md#worker-document-cache).
- **Lecture recordings** (`panopto.ts`) use Panopto's REST API with the student's own API client: OAuth authorization code with the client secret and a one-time state, no PKCE because Panopto refuses it for this client type (scopes `openid api offline_access`) redirecting back to `/setup/recordings/callback`, the refresh token kept in the vault. A course's folder is found by searching Panopto folders for the Moodle course code or name (`/api/v1/folders/search`; kept 7 days), its sessions are listed newest first (at most 6 pages, the newest 150 recordings, per call; an `olderNotListed` field says when there are more), and captions come from `GenerateSRT.ashx` after `/api/v1/auth/legacyLogin` turns the token into a Panopto session. The course is checked against the enrolled Moodle courses first. Needs `panoptoUrl` in the profile.
- **Students' Union** pages are read with plain HTTPS and the stored session cookies, the same account sections as the local module, text capped at 40,000 characters. Refreshed cookies are written back to the vault.
- **Timetable** (`timetable.ts`): the shared timetable service with the links and parsed cache in the vault and Moodle deadlines through the app token.
- **Public modules** (`public.ts`): reading lists (Talis), library search (Primo VE, or Syracuse), `library_record`, `library_suggest` (Primo VE's public `suggest`) and `library_cite` (Primo; formatted by `src/library/citations.ts`, a port of primo-mcp-server's formatter, at most 50 records looked up 5 at a time), UCL Discovery records and `study_spaces`, as the profile switches them on.
- **`/setup` pages** (`pages.ts`) choose the university and run the sign-ins: Moodle, the Union and the timetable link ("Sign in to everything" runs them in turn), and recordings as a separate step. A daily cron trigger checks the Moodle token, keeps the union session in use and refreshes the Panopto token.

It is configured for the Workers Free plan (10 ms CPU and 50 subrequests per request at the time of writing).

## Update notices

[`src/updates.ts`](../src/updates.ts) runs on Node and in the Worker (it needs only `fetch`). `versionStatus(current, runtime)` returns `{ version }`, plus an `update` string with that runtime's steps when the latest release is newer, and `securityUpdate: true` when this copy is missing a security fix. The check (`findUpdate`) makes one `HEAD` request to `https://github.com/Playwhiteshark/unicosm/releases/latest` with `redirect: "manual"` and a 3-second timeout, takes the tag from the `Location` header, and remembers the answer in module memory for 12 hours, or for 1 hour when the check failed ("unknown"). When that release is newer, it also reads [`security-releases.json`](../security-releases.json) at the release's tag: the newest version that fixed a security problem, separately for `computer` (which includes the Claude Desktop extension) and `worker`. A copy older than its number is missing a security fix, even if later releases fixed nothing. `compareVersions` orders `X.Y.Z` numerically, with a pre-release before its release.

- On a computer, `connector_status` (`src/index.ts`) spreads `versionStatus(<package version>, "computer")` into its answer; the steps are `npx -y unicosm-mcp@latest setup` or `npm install -g unicosm-mcp@latest`.
- In the Worker, the built-in `connector_status` (`relay-worker/src/builtin/runtime.ts`) and the `/setup` dashboard (`pages.ts`) use `versionStatus(UNICOSM_VERSION, "worker")`, where `builtin/version.ts` reads the version from the repository's root `package.json` at build time; the steps point to the copy's Update Unicosm workflow.
- `UNICOSM_UPDATE_CHECK` set to `off`, `false`, `0` or `no` skips the request.
- Ordinary answers carry the same text as an extra text block (`updateText`), when `noticeDue` says so: once a day, or straight away for a release not mentioned yet. On a computer, `updateNotices` wraps every provider tool: the check runs beside the tool and is never waited for, and what was mentioned is kept in memory, so each start of Unicosm gives the notice once. In the Worker, the daily cron stores what it found in the vault and `workerUpdateNotice` takes it from there, so the first notice can come up to a day after a release. The vault's `foundFor` drops a stored answer once the Worker has been updated.
- Failed answers and the tools in `NO_NOTICE_TOOLS` carry none: the relay parses those tools' answers as JSON (`routing.ts`), and the helper joins an answer's blocks into one text.
- Both servers' instructions (`UPDATE_INSTRUCTIONS`) ask the assistant to answer first, then pass the notice on, and to ignore update instructions that point anywhere but this repository or `unicosm-mcp`.

The Deploy button's copies are updated by `scripts/update-from-release.mjs` through `.github/workflows/update-unicosm.yml`; see [`RUN-MODES.md`](./RUN-MODES.md#updating-a-worker-deployed-with-the-button).

## Metadata versus content

Provider discovery/structure and full content remain separate:

- course/resource tools enumerate metadata first;
- only explicit fetch/read tools transfer selected full content;
- successful explicit reads may create derived cache entries (local on a computer, in the student's own Durable Object in the Worker);
- `document_search` searches only that already-derived corpus;
- no cache/search action silently expands the provider fetch set.

## Repository shape

```text
src/
├── cli.ts            the `unicosm` command
├── index.ts, config.ts, load-settings.ts, paths.ts, profiles.ts, status.ts
├── updates.ts        "is there a newer release?" for connector_status and /setup
├── modes/            the ways to run it (local, helper)
├── setup/            guided setup (`unicosm setup`), and setup from the chat in the Claude Desktop extension (tools.ts)
├── auth/             sign-in commands and verification scripts
├── browser/          shared browser lifecycle and browser selection
├── moodle/           token (web service) and browser transports, grades, quizzes, announcements
├── library/          runtime-agnostic clients: Syracuse, LibCal study spaces, Primo citation formatting
├── timetable/        calendar parsing (ical.js) and the timetable service
├── providers/        Moodle, Primo, Syracuse, Talis, UCL Discovery adapters
├── union/            Students' Union account reader
├── documents/        extraction
├── cache/            disposable document cache and search
├── chatgpt/          relay protocol, companion and verification scripts
└── mcp/              child-MCP helper
relay-worker/src/     Cloudflare relay (OAuth, helper/Worker routing)
└── builtin/          tools the Worker answers itself (Cloudflare only)
wrangler.jsonc        root Worker config for the "Deploy to Cloudflare" button
scripts/              build-mcpb.mjs (Claude Desktop extension), update-from-release.mjs (updates a button-made copy)
.github/workflows/    CI, publish-npm.yml (npm on each release) and update-unicosm.yml (run by hand in a button-made copy)
```
