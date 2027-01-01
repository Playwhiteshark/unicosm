# Tests

Deterministic tests run with Node's test runner through `tsx`: `npm test` runs every `tests/*.test.ts`, and `npm run check` adds the typecheck. They need no network, no credentials and no university account. [`docs/TESTING.md`](../docs/TESTING.md) says what each area covers and lists the opt-in real-account checks (`npm run verify:*`), which live in `src/` rather than here.

| Files | What they test |
|---|---|
| `moodle-app-token.test.ts`, `moodle-grades.test.ts`, `moodle-quiz.test.ts`, `moodle-announcements.test.ts`, `moodle-activity-search.test.ts`, `moodle-changes.test.ts`, `browser-course-state.test.ts`, `browser-state.test.ts`, `browser-idle-lifecycle.test.ts` | Moodle over the app token and the browser fallback: parsers, completion, grades, quizzes, announcements, activity search, what changed, browser lifecycle |
| `timetable.test.ts` | calendar links and the timetable tools |
| `libcal.test.ts`, `study-spaces.test.ts` | the LibCal client and the `study_spaces` tool, including the computer's `location: "all"` and the Worker's per-call cap |
| `syracuse.test.ts`, `primo-record.test.ts`, `citations.test.ts`, `urls.test.ts` | library, reading-list (Talis) and UCL Discovery adapters |
| `extract.test.ts`, `document-cache.test.ts` | text extraction and the local document cache |
| `panopto-captions.test.ts`, `moodle-browser.test.ts` | recording captions on a computer; the Moodle browser transport's file, folder, course and bot-check parsing, Panopto transcripts and shared slow-listing jobs |
| `updates.test.ts` | update notices: the release check, its memory, security releases, notices in ordinary answers and `UNICOSM_UPDATE_CHECK=off` |
| `update-from-release.test.ts` | `scripts/update-from-release.mjs`, which updates a copy made by the Deploy button, on git repositories made in a temporary folder |
| `relay-builtin.test.ts`, `relay-routing.test.ts`, `relay-documents.test.ts`, `relay-public.test.ts`, `relay-grant-route.test.ts`, `relay-panopto.test.ts`, `relay-simulator.test.ts`, `production-tool-policy.test.ts`, `oauth-page.test.ts`, `device-companion.test.ts` | the relay Worker, its built-in runtime and routing, the tool allowlist and the helper |
| `relay-oauth-client.test.ts` | the OAuth verifier: continuation pages and legacy redirects, code/state preservation and rejection of invalid responses |
| `packaging.test.ts` | setup and packaging helpers: browser detection, the settings folder and file, assistant configs, relay setup, login items, run-mode defaults (including the retired `server` mode), both Wrangler configs |
| `webmcp-probe.test.ts` | the WebMCP probe page |

`fixtures/` holds small synthetic or scrubbed inputs (Moodle pages and their extracted snapshots, LibCal pages, Primo and Syracuse answers). `grade-report-browser.ts` and `activity-browser.ts` are helpers that regenerate those snapshots in a real browser (see `docs/TESTING.md`).

Never add real credentials, browser sessions, authenticated request dumps, real student data or licensed lecture and library documents as fixtures.
