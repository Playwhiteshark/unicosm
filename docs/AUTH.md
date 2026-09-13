# Authentication decision record

## Decision

For UCL Moodle, the preferred working path is **normal UCL/Microsoft SSO in a dedicated local Edge profile**, followed by reuse of a saved local Moodle-only Playwright storage state.

A token-backed path remains available for future compatibility, but UCL currently does not support the normal Moodle mobile-app route and the observed Moodle Security Keys page exposes an **RSS token**, not a Moodle Web Services/API token. Do not use the RSS token as `UCL_MOODLE_TOKEN`.

## Proven real-account behavior

Real UCL-account testing has established all of the following:

- interactive UCL/Microsoft SSO succeeds in the dedicated Edge profile;
- `/my/courses.php` is authenticated and exposes a Moodle `sesskey`;
- the authenticated account exposes enrolled courses in the dashboard;
- the reusable auth-state file contains the real Moodle session cookie while keeping Microsoft identity-provider state out of the reusable Moodle state;
- restoring the saved state in **headed Edge succeeds**;
- restoring the same saved state in **headless Edge does not authenticate**;
- `core_course_get_enrolled_courses_by_timeline_classification` is available through UCL browser AJAX;
- UCL's own course page calls `core_courseformat_get_state` and `core_course_get_contents`;
- direct connector calls to `core_course_get_contents` fail on the tested UCL surface, so the connector uses `core_courseformat_get_state` for course structure;
- real enrolled courses can be listed and structurally inspected through the public MCP surface;
- one real Moodle `resource` activity has been explicitly selected, fetched as a valid PDF, and extracted to Markdown through `moodle_fetch_resource` and `moodle_read_resource`;
- UCL may redirect a selected same-host Moodle resource activity to a different HTTPS document-serving host; that redirect is valid only after the user-selected Moodle activity is revalidated and opened through the authenticated headed browser.

Therefore the supported browser transport defaults to **headed Edge**. Headless mode is retained only as an explicit compatibility/debug override.

## Interactive authentication

Run:

```powershell
npm run auth:moodle-browser
```

This uses `playwright-core` with an installed browser (Microsoft Edge by default on Windows) and a dedicated profile:

```text
.local/moodle-browser-profile
```

The user completes UCL/Microsoft SSO manually. The connector never asks for, stores, or replays the UCL password and never copies the user's ordinary browser profile.

After successful Moodle authentication, the command also saves a Moodle-scoped reusable Playwright storage state:

```text
.local/moodle-browser-storage-state.json
```

Only cookies/storage applicable to the configured Moodle site are copied into that file; Microsoft identity-provider state is not copied. Both the profile and the storage-state file are credential-equivalent local authentication material and must never be committed, uploaded, pasted into chat, or used as fixtures.

The auth command also writes a sanitized report at `.local/moodle-browser-report.json`. That report omits cookie values, storage values, sesskey values, user identity, course names/IDs and document contents and is safe to share for debugging.

## Runtime behavior

Normal browser-backed Moodle operations restore the saved Moodle state into **headed Edge** and keep one browser/context alive for the lifetime of the connector process. The connector does not open a new browser for every tool call.

The working browser transport uses Moodle's authenticated AJAX service only for functions proven against UCL:

```text
moodle_status / moodle_courses
  -> core_course_get_enrolled_courses_by_timeline_classification

moodle_course_outline / moodle_resources
  -> core_courseformat_get_state
```

`core_courseformat_get_state(courseid)` returns encoded course state containing ordered sections and visible course modules. The connector normalizes UCL's observed string-form IDs before mapping that state into the public MCP model.

The Moodle `sesskey` remains inside the browser page/context and is never returned to Node/client output.

## Selected file access

`moodle_resources` is metadata-only. It never exposes an authenticated underlying file URL and does not download files. For each visible Moodle `resource` activity it creates a random process-local `fileId` with a one-hour TTL. The ID refers to the visible resource activity, not to a cached secret URL.

When `moodle_fetch_resource` or `moodle_read_resource` receives that ID, the connector:

1. re-calls `core_courseformat_get_state` for the original course;
2. verifies the selected module is still visible and still a `resource` activity;
3. requires the current activity URL itself to be HTTPS on the configured Moodle host;
4. opens that selected activity with the authenticated headed browser;
5. if Moodle returns HTML, resolves only safe same-host `pluginfile.php` candidates from that selected page;
6. allows the real browser navigation to follow Moodle's normal HTTPS redirect chain to the final non-HTML document response, including an off-host document-serving endpoint;
7. only after that browser-authorized navigation, replays the final HTTPS file endpoint internally to obtain the raw bytes needed by MCP/document extraction;
8. rejects login responses, HTTP destinations, HTML/interstitial final responses, failed final-file fetches and oversized files;
9. never returns or logs the authenticated Moodle activity URL, final document URL, cookies, sesskey or token values;
10. returns raw bytes or passes them to the local document extractor only for that explicitly selected resource.

The real-account acceptance test produced a valid PDF byte stream and successful Markdown extraction through the public stdio MCP surface.

Browser file IDs intentionally do not survive a connector restart. Call `moodle_resources` again to obtain fresh IDs.

## Session expiry and revocation

The Moodle login cookie is session-scoped and UCL/Moodle may separately impose inactivity/session timeouts. The connector therefore treats the saved browser state as a renewable local credential, not a permanent login.

If UCL invalidates the stored session, Moodle tools fail with an authentication-required error instructing the user to rerun:

```powershell
npm run auth:moodle-browser
```

No password/MFA replay or timeout bypass is implemented.

To revoke the connector's local Moodle access, remove **both**:

```text
.local/moodle-browser-profile/
.local/moodle-browser-storage-state.json
```

Deleting only the profile is not sufficient while a reusable storage-state file still exists. Local deletion does not change the user's UCL password or account.

Session reuse after normal connector restarts is proven. A deliberate local auth-state reset or natural UCL expiry followed by a fresh successful re-authentication remains the one lifecycle behavior not yet explicitly exercised in Issue #1; do not describe natural expiry recovery as tested until it is observed.

## Verification commands

Sanitized transport smoke test:

```powershell
npm run smoke:moodle-browser
```

This inspects enrolled-course structure without downloading course files and prints only bounded structural/status information.

Public MCP verifier:

```powershell
npm run verify:moodle-mcp
npm run verify:moodle-mcp -- --scan-resources
npm run verify:moodle-mcp -- --course <index>
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify
```

The final command is explicitly gated because it performs the selected fetch/read. It prints fetch metadata and only a bounded extraction preview. For PDFs it also reports simple raw-byte integrity checks so a browser viewer response cannot be mistaken for the actual document bytes.

Session-reuse diagnostic:

```powershell
npm run diagnose:moodle-browser
```

This reports cookie names/domain/flags and boolean/count authentication signals, never cookie values.

Page-surface diagnostic:

```powershell
npm run diagnose:moodle-surface
```

This reports sanitized structural/AJAX metadata and was used to identify UCL's actual course-page surface before selecting the course-format state transport.

Optional runtime override for explicit testing only:

```text
UCL_MOODLE_BROWSER_HEADLESS=1
```

The working UCL default is headed mode.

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
- commit or paste a UCL password, cookie value, SSO assertion, sesskey or token into Git/chat/issues;
- commit browser profiles, cookie databases or storage-state dumps;
- put real UCL credentials into CI;
- automate UCL/Microsoft password replay;
- attach to/copy the user's ordinary browser profile;
- silently download all enrolled-course content during authentication or indexing;
- expose Playwright as a generic browser tool through this MCP;
- trust arbitrary off-host URLs supplied directly by Moodle metadata as selected files.

## Issue #1 completion criteria

The public MCP surface is now proven on the real account for:

1. `moodle_status`;
2. `moodle_courses`;
3. one `moodle_course_outline`;
4. one `moodle_resources` result;
5. one explicitly selected `moodle_fetch_resource`;
6. one real PDF through `moodle_read_resource`;
7. session reuse after normal connector restarts;
8. no credential/session leakage observed in normal diagnostic/verifier output.

Keep Issue #1 open only for the remaining lifecycle check: deliberately clear/expire the dedicated local auth state, re-authenticate normally with `npm run auth:moodle-browser`, and confirm the MCP path recovers without credential leakage.

## Other providers

- ReadingLists@UCL: public Talis endpoints; no user credential.
- UCL Explore / Primo: public discovery endpoint; no UCL account credential.
- UCL Discovery: public repository record/OA-file access.