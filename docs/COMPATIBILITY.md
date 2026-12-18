# What Unicosm works with

Which university systems Unicosm reads, which it could read with new code, and which it can't. `unicosm setup --check <Moodle address, university website or email domain>` checks a university against this list from its public pages (add `--courses` after the Moodle sign-in to see which recording system the student's courses use). Statuses match that command's output:

- **works**: supported as is; at most a profile entry (an address) is needed.
- **new code**: the university uses a system Unicosm doesn't read yet. Difficulty is a rough guide: *small* is an adapter over a public or student API, *medium* is a new API client with its own sign-in, *large* means reading pages after a browser sign-in because the API needs the university to register an app.
- **not possible**: known not to work, with the reason.

Universities tested end to end are listed at the bottom. Everything else in "works" is built against the system's documented or observed behaviour, not tested at every university that runs it.

## Learning platform

| System | Status | Notes |
|---|---|---|
| Moodle, Moodle app allowed | works | Most Moodle sites. Whatever the site is called ("intranet", "VLE"). |
| Moodle, Moodle app switched off | not possible | Unicosm reads Moodle through the app's web service. The university can switch it on (Site administration, Mobile app). |
| Moodle with a branded app (own URL scheme) | works | Sign in with `signin moodle --paste` (see the skill's how-it-works guide). |
| Canvas | new code (medium) | Official REST API with student personal access tokens, where the university allows them. Issue #15. |
| Sakai | new code (medium) | Direct API usable after a browser sign-in. |
| Brightspace (D2L) | new code (large) | The API needs an app registered by the university. |
| Blackboard Learn | new code (large) | The REST API needs an app registered by the university. |

## Lecture recordings

| System | Status | Notes |
|---|---|---|
| Panopto | works | On a computer through Moodle (browser sign-in). Without a computer, only where students may create Panopto API clients. |
| Echo360, Kaltura, YuJa, Mediasite | new code (medium) | Each needs its own recordings adapter. |
| Microsoft Stream/Teams, YouTube, Vimeo | not planned | No transcript route Unicosm can use without the university's tenant consent or the owner's account. Course files and pages still work. |

## Other systems

| System | Status | Notes |
|---|---|---|
| Timetable: any iCal/ICS/webcal link | works | Plus Moodle deadlines with no link. |
| Reading lists: Talis Aspire | works | `readingListsUrl`. |
| Reading lists: Ex Libris Leganto | new code (medium) | |
| Library: Ex Libris Primo VE | works | `library` with `vid`, tab and scope. Needs uv. |
| Library: Archimed Syracuse | works | Search only. |
| Library: EBSCO Discovery, Summon, WorldCat Discovery | new code (medium) | |
| Repository: EPrints | works | `discoveryUrl` (built for UCL Discovery). |
| Repository: DSpace, Pure | new code (small to medium) | |
| Study spaces: Springshare LibCal | works | `studySpaces` with locations and room groups. |
| Students' Union account | works at UCL | Built for Students' Union UCL's site; another union needs adjustments (skill's how-it-works guide). |
| Student records (SITS and similar), attendance (SEAtS) | not planned yet | Issue #4 lists them by value and effort. |

## Tested universities

| University | What was tested | When |
|---|---|---|
| UCL | every module, on a computer and on the Cloudflare-only Worker | December 2026 |
| EU Business School | Moodle (app allowed), library (Syracuse), timetable | December 2026 |

When a university is checked and set up, add it here with what was tested, and add its profile to `profiles/` if it should be built in.
