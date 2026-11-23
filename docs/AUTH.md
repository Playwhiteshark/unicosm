# Authentication decision record

## Decision

For UCL Moodle, the preferred working path is **normal UCL/Microsoft SSO in a dedicated interactive browser profile**, followed by reuse of a saved Moodle-only Playwright storage state.

A token-backed path remains available for future compatibility, but UCL currently does not support the normal Moodle mobile-app route and the observed Moodle Security Keys page exposes an **RSS token**, not a Moodle Web Services/API token. Do not use the RSS token as `UCL_MOODLE_TOKEN`.

The current proven authentication flow is Windows/Edge. The production hosting target is laptop-independent; therefore the reusable provider-scoped storage state is now treated as a **portable credential artifact** that may be transferred only through an explicit secure deployment/auth-state channel to the user's own hosted connector runtime. It must never be committed to Git, pasted into chat/issues, exposed as an MCP resource, or printed in logs.

See [`HOSTING.md`](./HOSTING.md) for the hosting decision and deployment threat model.

## Hosted sign-in (Cloud Run)

For the always-on runtime, the user chose on 19 November 2026 to hold the **full sign-in profile in the cloud**, including Microsoft identity-provider cookies, so that expired UCL sessions can be renewed while the laptop is off. Renewal happens in two ways:

- silent SSO in a real headed browser;
- a short-lived private sign-in link where the user types their own password and MFA into the real pages.

No password or MFA value is ever stored or replayed. See [`CLOUD-RUN.md`](./CLOUD-RUN.md).

Evidence from 19 November 2026: re-running `npm run auth:moodle-browser` on the dedicated profile completed SSO with no interaction, using its retained Microsoft session. Plain HTTPS requests that carry the resulting `MoodleSession` cookie are blocked by UCL's Cloudflare managed challenge, so hosted Moodle access requires a real headed browser.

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
- UCL may redirect a selected same-host Moodle resource activity to a different HTTPS document-serving host; that redirect is valid only after the user-selected Moodle activity is revalidated and opened through the authenticated browser.

Those observations remain important compatibility evidence, but routine Windows assistant calls now default to **headless Edge** so they cannot create visible browser windows. Hosted Linux defaults to headed Chromium under Xvfb. The explicit authentication command remains visible and user-initiated.

The following remain **unproven** until the hosted deployment spike is run:

- restoring the same provider-scoped storage state in Linux/ARM64 Chromium;
- whether UCL accepts a session issued during local interactive auth when subsequent requests originate from the hosted connector's IP;
- the secure local-auth -> hosted-state replacement flow.

Do not describe those behaviors as production-proven yet.

## Interactive authentication

Run locally:

```powershell
npm run auth:moodle-browser
```

This uses `playwright-core` with an installed browser (Microsoft Edge by default on Windows) and a dedicated profile:

```text
.local/moodle-browser-profile
```

The user completes UCL/Microsoft SSO manually. The connector never asks for, stores, or replays the UCL password and never copies the user's ordinary browser profile.

After successful Moodle authentication, the command saves a Moodle-scoped reusable Playwright storage state:

```text
.local/moodle-browser-storage-state.json
```

Only cookies/storage applicable to the configured Moodle site are copied into that file; Microsoft identity-provider state is not copied.

Both the dedicated browser profile and storage-state file are credential-equivalent authentication material. The **profile stays local**. The minimal provider-scoped storage-state file may later be securely transferred to the user's own hosted runtime as part of the explicit deployment/auth refresh flow, but it must never travel through Git, ChatGPT conversation content, issue attachments, ordinary application logs, public object URLs, or CI artifacts.

The auth command also writes a sanitized report at `.local/moodle-browser-report.json`. That report omits cookie values, storage values, sesskey values, user identity, course names/IDs and document contents and is safe to share for debugging.

## Hosted authentication-state lifecycle

The desired production lifecycle is:

```text
initial auth / expiry recovery
  -> run interactive auth locally
  -> normal UCL/Microsoft SSO + MFA in local browser
  -> export Moodle-scoped Playwright storage state
  -> authenticated deployment command uploads/replaces only that secret state
  -> hosted connector restores it for provider calls
```

The hosted runtime must not receive the ordinary Edge profile or Microsoft identity-provider profile state.

A future command may wrap the secure transfer, for example conceptually:

```text
npm run auth:moodle-cloud
```

but that command does not exist merely because it is documented here; implementation and acceptance are separate work.

Before adding remote desktop/noVNC authentication, first test whether local-auth state remains valid from the hosted runtime. If it does, local interactive auth plus secure state replacement is the smaller and safer design.

### Hosted-state security requirements

Any implementation that stores the reusable state outside the laptop must:

- encrypt it at rest;
- restrict read/write access to the connector runtime and explicit deployment/auth tooling;
- avoid returning it through MCP/HTTP diagnostics;
- avoid cookie/session values in logs;
- support explicit deletion/revocation;
- keep production state out of GitHub Actions artifacts and repository secrets unless a later threat-model decision explicitly justifies that storage;
- never expose a generic public file-upload or file-download endpoint for auth state.

## Runtime behavior

Normal browser-backed Moodle operations restore the saved Moodle state lazily. They reuse one browser/context across nearby calls, then close browser resources after the configurable idle interval (120 seconds by default). Closing the browser does not remove the provider-scoped saved state, short-lived Moodle file IDs, or derived document cache.

On Windows, routine calls are headless and never open interactive authentication UI. If the state is expired or is not accepted in that browser mode, the tool reports reauthentication required. Only an explicit `npm run auth:moodle-browser` action opens the visible UCL/Microsoft flow. On hosted Linux, headed Chromium runs inside Xvfb and has no visible laptop window.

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

`moodle_resources` is metadata-only. It never exposes an authenticated underlying file URL and does not download files. Random process-local `fileId` values with a one-hour TTL may represent a visible Resource or Page activity, a file listed inside a visible Folder, or a same-host `pluginfile.php` file linked from visible rendered Label/Text-and-media content. Label text and links come from paced, briefly cached course/section-page snapshots: one-section-per-page courses fetch only sections with unresolved labels, never one page per label, and each section response is verified against the requested section identity.

When `moodle_fetch_resource` or `moodle_read_resource` receives that ID, the connector:

1. re-calls `core_courseformat_get_state` for the original course and reuses/refreshes its bounded rendered Label snapshot;
2. verifies the selected module is still visible and still has the expected Resource, Page, Folder, or Label type; Label-derived files must still match a normalized same-host embedded file link;
3. requires Resource/Page/Folder activity URLs and Label `pluginfile.php` URLs to be HTTPS on the configured Moodle host;
4. opens only that selected activity/file with the authenticated browser; a Page read returns bounded rendered text without following its embedded links;
5. if a Resource activity returns HTML, resolves only safe same-host `pluginfile.php` candidates from that selected page;
6. allows the real browser navigation to follow Moodle's normal HTTPS redirect chain to the final non-HTML document response, including an off-host document-serving endpoint;
7. only after that browser-authorized navigation, replays the final HTTPS file endpoint internally to obtain the raw bytes needed by MCP/document extraction;
8. rejects login responses, HTTP destinations, HTML/interstitial final responses, failed final-file fetches and oversized files;
9. never returns or logs the authenticated Moodle activity URL, final document URL, cookies, sesskey or token values;
10. returns raw bytes or passes them to the document extractor only for that explicitly selected resource.

The real-account acceptance test produced a valid PDF byte stream and successful Markdown extraction through the public stdio MCP surface.

Browser file IDs intentionally do not survive a connector restart. Call `moodle_resources` again to obtain fresh IDs.

## Session expiry and revocation

The Moodle login cookie is session-scoped and UCL/Moodle may separately impose inactivity/session timeouts. The connector therefore treats the saved browser state as a renewable credential, not a permanent login.

If UCL invalidates the stored session, Moodle tools fail with an authentication-required error. In local development the recovery command remains:

```powershell
npm run auth:moodle-browser
```

In hosted production, successful re-authentication must also replace the hosted provider-scoped state through the approved secure transfer path.

No password/MFA replay or timeout bypass is implemented.

To revoke local connector access, remove both:

```text
.local/moodle-browser-profile/
.local/moodle-browser-storage-state.json
```

Once cloud hosting exists, revocation must additionally delete the hosted copy. Deleting only the local profile is not sufficient while any reusable storage-state copy still exists.

## Verification commands

Sanitized transport smoke test:

```powershell
npm run smoke:moodle-browser
```

Public MCP verifier:

```powershell
npm run verify:moodle-mcp
npm run verify:moodle-mcp -- --scan-resources
npm run verify:moodle-mcp -- --course <index>
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify
```

Session-reuse diagnostic:

```powershell
npm run diagnose:moodle-browser
```

Page-surface diagnostic:

```powershell
npm run diagnose:moodle-surface
```

Optional local runtime override for deliberate compatibility testing:

```text
UCL_MOODLE_BROWSER_HEADLESS=0
```

Windows defaults to headless; Linux defaults to headed under the host's display/Xvfb. Do not use a headed Windows override for routine assistant traffic.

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
- trust arbitrary off-host URLs supplied directly by Moodle metadata as selected files;
- expose a public remote-desktop/auth-state upload surface merely for convenience.

## Other providers

- Students' Union UCL: authenticated browser state is also credential-equivalent and must follow the same hosted-state principles; see `STUDENT-UNION-INTEGRATION.md`.
- ReadingLists@UCL: public Talis endpoints; no user credential.
- UCL Explore / Primo: public discovery endpoint; no UCL account credential.
- UCL Discovery: public repository record/OA-file access.
