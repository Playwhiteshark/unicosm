# Authentication decision record

## Decision

For UCL Moodle, the preferred working path is now **normal UCL/Microsoft SSO in a dedicated local browser profile**, reused by the connector through Playwright.

A token-backed path remains available for future compatibility, but UCL currently does not support the normal Moodle mobile-app route and the user's Moodle Security Keys page exposes an **RSS token**, not a Moodle Web Services/API token.

Do not use the RSS token as `UCL_MOODLE_TOKEN`.

## Proven real-account behavior

The real UCL account successfully completed the dedicated-browser probe. The sanitized result established:

- authenticated Moodle session: yes;
- final page: `/my/courses.php`;
- Moodle session `sesskey` present: yes (value never recorded);
- enrolled course links detected: 3;
- one real course could be inspected structurally;
- standard REST endpoint exists and returned JSON, but a tokenless Web Services request was classified `invalid-token`.

This is enough evidence to stop treating a Web Services/mobile token as the primary UCL plan.

## Browser-session transport

Authenticate or refresh with:

```powershell
npm run auth:moodle-browser
```

The command uses `playwright-core` and an installed browser (Microsoft Edge by default on Windows), with a dedicated profile at:

```text
.local/moodle-browser-profile
```

The user completes UCL/Microsoft SSO manually. The connector never asks for, stores or replays the UCL password and never copies the user's normal Brave/browser profile.

The auth command writes a sanitized report at `.local/moodle-browser-report.json`. The report omits cookies, storage values, sesskey values, user identity, course names/IDs and document contents. The **profile directory itself is credential-equivalent local state** and must never be committed, uploaded, pasted into chat, or used as a test fixture.

Normal MCP operations launch the same dedicated profile headlessly. The browser transport uses Moodle's authenticated AJAX service rather than arbitrary visual scraping:

```text
moodle_status
  -> core_webservice_get_site_info

moodle_courses
  -> core_course_get_enrolled_courses_by_timeline_classification

moodle_course_outline
moodle_resources
  -> core_course_get_contents
```

The AJAX calls execute inside the authenticated Moodle page, so the Moodle `sesskey` stays inside the browser context and is not returned to Node/client output.

## Selected file access

`moodle_resources` never exposes Moodle's authenticated file URL. Instead the browser transport creates a random process-local `fileId` with a one-hour TTL.

When `moodle_fetch_resource` or `moodle_read_resource` receives that ID, the connector:

1. re-calls `core_course_get_contents` for the original course;
2. verifies that the module/file is still visible and matches the recorded filename/path/size identity;
3. uses the **current** same-host Moodle file URL internally;
4. strips any `token` query parameter before browser-session fetching;
5. rejects non-HTTPS or non-Moodle-host URLs;
6. fetches only that explicitly selected resource;
7. returns raw bytes or passes them to the existing local document extractor.

Browser file IDs intentionally do not survive a connector restart. Call `moodle_resources` again to obtain fresh IDs.

## Session expiry and revocation

If the browser profile is missing or the stored UCL session expires, Moodle tools return an authentication-required error instructing the user to run:

```powershell
npm run auth:moodle-browser
```

Deleting `.local/moodle-browser-profile` revokes the connector's locally stored browser access. It does not change the user's UCL password or account.

No background password refresh or SSO credential replay is implemented.

## Sanitized transport smoke test

After authenticating, verify the structured browser transport without downloading course files:

```powershell
npm run smoke:moodle-browser
```

This checks site info, course listing, one course outline and one resource listing. It prints only counts/status and no course names/IDs, session values, file URLs or document contents.

## Optional token transport

If UCL later exposes a genuine supported Moodle Web Services/mobile token, setting `UCL_MOODLE_TOKEN` switches Moodle operations to the existing `moodle-mcp@0.2.0` child.

That path maps:

```text
moodle_get_site_info      -> moodle_status
moodle_list_courses       -> moodle_courses
moodle_get_course         -> moodle_course_outline
moodle_list_resources     -> moodle_resources
moodle_download_file      -> moodle_fetch_resource / moodle_read_resource
```

The upstream package's assignment/grade/calendar/forum/etc. tools are deliberately not re-exported.

Do not use username/password calls to `/login/token.php` for UCL SSO and do not automate Microsoft credentials.

## Forbidden approaches

Do not:

- treat the Moodle RSS token as an API/Web Services token;
- commit or paste a UCL password, cookie, SSO assertion, sesskey or token into Git/chat/issues;
- commit browser profiles, cookie databases or storage-state dumps;
- put real UCL credentials into CI;
- automate UCL/Microsoft password replay;
- attach to/copy the user's ordinary browser profile;
- silently download all enrolled-course content during authentication or indexing;
- expose Playwright as a generic browser tool through this MCP.

## Issue #1 completion criteria

Browser authentication itself is now proven. Close Issue #1 only after the actual MCP tool surface is verified on the real account for:

1. `moodle_status`;
2. `moodle_courses`;
3. one `moodle_course_outline`;
4. one `moodle_resources` result;
5. one explicitly selected `moodle_fetch_resource`;
6. one PDF/PPTX/DOCX through `moodle_read_resource`;
7. session reuse after a normal connector restart;
8. re-authentication behavior after local session expiry/reset;
9. no credential/session leakage in output/logs/source/fixtures.

## Other providers

- ReadingLists@UCL: public Talis endpoints; no user credential.
- UCL Explore / Primo: public discovery endpoint; no UCL account credential.
- UCL Discovery: public repository record/OA-file access.
