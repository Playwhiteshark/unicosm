# Authentication

## Decision

Moodle uses the **Moodle app (mobile web service) token**. `unicosm signin moodle` (developers: `npm run auth:moodle-app`) opens a visible browser at Moodle's own app-launch page (`/admin/tool/mobile/launch.php?service=moodle_mobile_app`), the student signs in with their normal university SSO, and Moodle hands back the same token the official Moodle app gets. The connector then calls Moodle's REST API (`webservice/rest/server.php`) and file endpoint (`webservice/pluginfile.php`) directly. No browser, cookies or home egress are needed for Moodle after sign-in, so this also works from a cloud host. A Cloudflare-only Worker uses the same launch page from the student's own browser; see [Sign-in on a Cloudflare-only Worker](#sign-in-on-a-cloudflare-only-worker).

How the sign-in hands the token back:

- The launch URL carries a random `passport`, `urlscheme=moodlemobile` and `confirmed=1`. `confirmed=1` makes Moodle render its "open the app" page (a link with id `launchapp`) on every platform instead of only on phones, so the sign-in can always read the link from the page as well as from the redirect.
- The final link is `<scheme>://token=<base64>`. The scheme is `moodlemobile` unless the site sets `forcedurlscheme` for its own branded Moodle app; Moodle then uses that scheme instead. Any scheme is accepted (`isAppLaunchLink` in `src/auth/moodle-app-token-parse.ts`) except web and file schemes such as `http`/`https`.
- The decoded value is `signature:::token[:::privatetoken]`. The signature must equal `md5(wwwroot + passport)` for this request, or the answer is discarded.
- Only the web-service token is kept. The `privatetoken` (which Moodle uses to open auto-login browser sessions) is dropped and never written to the token file. A token file written by an older version may still hold one; nothing reads it, and signing in again rewrites the file without it.

The RSS token shown on Moodle's Security keys page is a different thing and is not an API token. Do not use it as `UCL_MOODLE_TOKEN`.

The **browser-session transport** (dedicated profile and Moodle's own AJAX/pages) remains:

- as the Moodle fallback when no app token is configured;
- as the only route for **Panopto lecture recordings**, which Moodle launches through LTI and which the app API does not expose;
- for the Students' Union, which is not Moodle.

For an always-on server, the provider-scoped storage state is a **portable credential artifact** that may be transferred only through an explicit secure channel to the user's own server. It must never be committed to Git, pasted into chat/issues, exposed as an MCP resource, or printed in logs.

See [`HOSTING.md`](./HOSTING.md) for hosting options and the threat model.

## Hosted sign-in

For an always-on server that needs the browser transport, the server can hold the **full sign-in profile**, including Microsoft identity-provider cookies, so that expired sessions can be renewed while the student's computer is off. This is an explicit opt-in of the person running the server. Renewal happens in two ways:

- silent SSO in a real headed browser;
- a short-lived private sign-in link where the student types their own password and MFA into the real pages.

No password or MFA value is ever stored or replayed. See [`CLOUD-RUN.md`](./CLOUD-RUN.md).

Plain HTTPS requests that carry a `MoodleSession` cookie can be blocked by UCL's Cloudflare managed challenge, so browser-based Moodle access from a server requires a real headed browser. The app token avoids this.

## Observed browser-session behavior (UCL Moodle)

- interactive SSO succeeds in the dedicated browser profile;
- `/my/courses.php` is authenticated and exposes a Moodle `sesskey`;
- the reusable auth-state file contains the Moodle session cookie while keeping Microsoft identity-provider state out of the reusable Moodle state;
- restoring the saved state in a **headed** browser works; restoring it in a **headless** browser may not authenticate;
- `core_course_get_enrolled_courses_by_timeline_classification` is available through browser AJAX;
- the course page calls `core_courseformat_get_state` and `core_course_get_contents`; direct connector calls to `core_course_get_contents` failed over browser AJAX, so the browser transport uses `core_courseformat_get_state` for course structure (the token transport can call `core_course_get_contents` directly);
- Moodle may redirect a selected same-host resource activity to a different HTTPS document-serving host; that redirect is valid only after the user-selected activity is revalidated and opened through the authenticated browser.

Routine local calls default to a **headless** browser so they cannot create visible windows. A hosted Linux server defaults to headed Chromium under Xvfb. The explicit sign-in command is always visible and user-initiated.

## Interactive authentication

Run locally:

```powershell
unicosm signin recordings     # developers: npm run auth:moodle-browser
```

This uses `playwright-core` with an installed browser (Microsoft Edge by default on Windows) and a dedicated profile:

```text
<settings folder>/moodle-browser-profile
```

The user completes SSO manually. The connector never asks for, stores, or replays the university password and never copies the user's ordinary browser profile.

After successful Moodle authentication, the command saves a Moodle-scoped reusable Playwright storage state:

```text
<settings folder>/moodle-browser-storage-state.json
```

Only cookies/storage applicable to the configured Moodle site are copied into that file; Microsoft identity-provider state is not copied.

Both the dedicated browser profile and storage-state file are credential-equivalent authentication material. The **profile stays local**. The minimal provider-scoped storage-state file may be securely transferred to the user's own server as part of the explicit deployment/auth refresh flow, but it must never travel through Git, ChatGPT conversation content, issue attachments, ordinary application logs, public object URLs, or CI artifacts.

The auth command also writes a sanitized report at `<settings folder>/moodle-browser-report.json`. That report omits cookie values, storage values, sesskey values, user identity, course names/IDs and document contents and is safe to share for debugging.

## Hosted authentication-state lifecycle

```text
initial auth / expiry recovery
  -> sign in locally (normal SSO + MFA in a local browser)
  -> export the provider-scoped Playwright storage state
  -> `unicosm server-push` uploads/replaces only that secret state
  -> the server restores it for provider calls
```

or the student signs in through a private sign-in link served by the server (`unicosm server-link <moodle|union>`). The server must not receive the ordinary browser profile.

### Hosted-state security requirements

Any implementation that stores the reusable state outside the student's computer must:

- encrypt it at rest;
- restrict read/write access to the connector runtime and explicit deployment/auth tooling;
- avoid returning it through MCP/HTTP diagnostics;
- avoid cookie/session values in logs;
- support explicit deletion/revocation;
- keep production state out of CI artifacts and repository secrets unless a threat-model decision explicitly justifies that storage;
- never expose a generic public file-upload or file-download endpoint for auth state.

## Runtime behavior

Normal browser-backed Moodle operations restore the saved Moodle state lazily. They reuse one browser/context across nearby calls, then close browser resources after the configurable idle interval (120 seconds by default). Closing the browser does not remove the provider-scoped saved state, short-lived Moodle file IDs, or derived document cache.

Routine local calls are headless and never open interactive authentication UI. If the state is expired or is not accepted in that browser mode, the tool reports reauthentication required. Only an explicit sign-in command opens the visible SSO flow. On a hosted Linux server, headed Chromium runs inside Xvfb and has no visible window.

The browser transport uses Moodle's authenticated AJAX service only for these functions:

```text
moodle_status / moodle_courses
  -> core_course_get_enrolled_courses_by_timeline_classification

moodle_course_outline / moodle_resources
  -> core_courseformat_get_state
```

`core_courseformat_get_state(courseid)` returns encoded course state containing ordered sections and visible course modules. The connector normalizes string-form IDs before mapping that state into the public MCP model.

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

Browser file IDs intentionally do not survive a connector restart. Call `moodle_resources` again to obtain fresh IDs.

## Session expiry and revocation

The Moodle login cookie is session-scoped and UCL/Moodle may separately impose inactivity/session timeouts. The connector therefore treats the saved browser state as a renewable credential, not a permanent login.

If UCL invalidates the stored session, Moodle tools fail with an authentication-required error. The recovery command is `unicosm signin recordings` (or `signin union`), run again.

On a hosted server, successful re-authentication must also replace the server's provider-scoped state (`unicosm server-push`, or a sign-in link).

No password/MFA replay or timeout bypass is implemented.

To revoke local connector access, remove both:

```text
<settings folder>/moodle-browser-profile/
<settings folder>/moodle-browser-storage-state.json
```

If a server holds a copy, revocation must additionally delete the hosted copy. Deleting only the local profile is not sufficient while any reusable storage-state copy still exists.

## Verification commands

Sanitized transport smoke test:

```powershell
npm run smoke:moodle-browser
```

Public MCP verifier (exercises the connector's own Moodle tools on whichever transport is active):

```powershell
npm run verify:moodle-mcp
npm run verify:moodle-mcp -- --scan-resources
npm run verify:moodle-mcp -- --course <index>
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify
```

Moodle app token transport only (counts only):

```powershell
npm run verify:moodle-app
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

Local runs default to headless; the hosted server runtime runs headed under Xvfb. Do not use a headed override for routine assistant traffic.

## Moodle app token transport

Sign in, check, forget:

```powershell
unicosm signin moodle              # headed browser, normal SSO; saves the token in your settings folder
unicosm signin moodle --status     # checks the configured token still works
unicosm signin moodle --forget     # deletes the local token file
npm run verify:moodle-app          # developers: live smoke test; prints counts only
```

Where the token comes from, in order: `UCL_MOODLE_TOKEN` (or `MOODLE_TOKEN`) in the environment, then the token file (`UCL_MOODLE_APP_TOKEN_FILE`, default `moodle-app-token.json` in the settings folder). A token file written for another Moodle site is ignored. On Cloud Run the token is the Secret Manager secret `ucl-moodle-token` (`ucl-moodle-token-<account>` per extra account), set with `deploy/cloud-run/set-moodle-token.ps1` and wired by `deploy.ps1` when it exists.

How it is kept safe:

- **Read-only allowlist.** The token can also submit work, post and message. `src/moodle/ws-client.ts` refuses every function not on `READ_ONLY_FUNCTIONS` before a request is made. Adding a function there is a security review item and must be a read.
- **Honest identity.** Requests send `User-Agent: Unicosm/0.1 (personal study assistant)`. Never imitate the Moodle app or a browser to pass bot checks. If Cloudflare challenges a request, report it.
- **No token in output.** File links become opaque `fileId`s. Downloads are restricted to the configured site's `pluginfile.php` and the token is added only for the request itself.
- **Signed hand-off.** The launch redirect is accepted only when `md5(siteUrl + passport)` matches the passport this process sent. The sign-in browser uses a fresh temporary profile that is deleted afterwards.

Revoking: delete the token file, or remove the secret, and reset "Moodle mobile web service" under Moodle → Preferences → Security keys.

When the token expires, tools say "Moodle rejected the connector's Moodle app token". Run `unicosm signin moodle` again (and `set-moodle-token.ps1` for Cloud Run). The token's lifetime is set by the university.

The computer sign-in never uses username/password calls to `/login/token.php`. The Cloudflare-only Worker offers such a form only where Moodle's own login page has a username/password form (see below); UCL signs in through Microsoft SSO, where that form is not offered. Microsoft credentials are never automated.

## Sign-in on a Cloudflare-only Worker

In the Cloudflare-only way to run it ([`RUN-MODES.md`](./RUN-MODES.md#cloudflare-only-no-computer)) there is no local browser to catch Moodle's hand-off, so the student does the sign-in in their own browser and pastes the result into the Worker's `/setup` pages. The code is in [`relay-worker/src/builtin/`](../relay-worker/src/builtin).

**Opening `/setup`.** The pages open with either:

- the pairing code (`PAIRING_SECRET`), compared in constant time; or
- a private link `https://<your-worker>/setup?k=...` that tool errors include when a sign-in is missing or has stopped working. `k` is an expiry time plus an HMAC-SHA256 signature over the account and that time, keyed from `PAIRING_SECRET` (`links.ts`). It works for 2 hours, and the page drops it from the address bar straight away.

Either one sets a signed cookie (`Path=/setup`, `HttpOnly`, `Secure`, `SameSite=Lax`): 30 days after the pairing code, 2 hours after a link. Changing `PAIRING_SECRET` invalidates every link and cookie.

**Choosing the university.** The student picks a bundled profile (`ucl`, `eu-business-school`) or types any Moodle address. For an address the Worker calls Moodle's public `tool_mobile_get_public_config` and refuses the site if the Moodle app (mobile web services) is switched off there.

**Moodle**, three ways:

1. **Paste the app link (normal).** The page opens Moodle's official app-launch URL, `admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=<random>&urlscheme=moodlemobile&confirmed=1` (or the `launchurl` the site's public config gives). The student signs in normally, including SSO and MFA, then copies the "open the app" link instead of tapping it and pastes it back within 20 minutes. Any URL scheme is accepted, so universities with their own branded Moodle app work. The Worker checks the signature against `md5(wwwroot + passport)` for this sign-in and keeps only the web-service token, as on a computer.
2. **Paste a token.** A bare 32-character hexadecimal Moodle app token (for example one from `unicosm signin moodle`) is accepted as it is.
3. **Username and password.** Only where Moodle's public config reports `showloginform: 1` (Moodle's own login page has a username/password form, not only SSO). The Worker sends them once to Moodle's official `login/token.php` with `service=moodle_mobile_app` and keeps the token it gets back. The password is not stored.

Each way ends with `core_webservice_get_site_info`, and the token is kept only if Moodle accepts it.

**Students' Union** (UCL: a Drupal site with "Login via UCL", which goes to Microsoft). The Worker starts the union's own sign-in (`unionSigninPath`, `/ucl-login/start` for UCL, or the university sign-in link it finds on `/user/login`) and keeps the cookies from that start. It changes the Microsoft request to `response_mode=fragment`, so the code and state come back after `#`: the union's server never sees them (with the default query mode the union's page would try the code itself, fail the state check and redirect home, using it up), and the browser keeps them across the union's redirect to its home page. The student signs in on Microsoft in their own browser, lands on the union home page (still signed out) with `#code=…` at the end of the address, copies that whole address and pastes it back within 15 minutes; the Worker sends the code and state to the union's return address with the cookies it kept and checks that the union now shows a signed-in page. After that the union's pages are read with plain HTTPS requests carrying the session cookies, no browser.

**Lecture recordings (Panopto API client).** Optional, on `/setup/recordings`, where the profile has a `panoptoUrl`. The student creates an API client for their own Panopto account (their name, then User Settings, then API Clients, then Create a new API Client; type "Server-side Web Application"; CORS origin `https://<your-worker>`; redirect URL `https://<your-worker>/setup/recordings/callback`) and pastes its Client ID and Client Secret. The Worker then sends them to Panopto's own `/Panopto/oauth2/connect/authorize` with an authorization-code request (the client secret and a random one-time `state`, scopes `openid api offline_access`; no PKCE, because Panopto refuses the code exchange for this client type when a verifier is sent). The student signs in there as usual; Panopto redirects back to the callback, which must match the pending sign-in's `state` within 15 minutes, and the Worker exchanges the code at `/Panopto/oauth2/connect/token`. It keeps the client ID and secret, the refresh token and a short-lived access token. Rotated refresh tokens are saved; `invalid_grant` or `invalid_client` marks the connection ended. Captions need a Panopto web session, which `/Panopto/api/v1/auth/legacyLogin` gives in exchange for the access token for that request only. This works only where the university lets students create API clients, and has not yet been tried against a live university; without it, recordings need the computer helper.

**Timetable link.** On `/setup/timetable` the student pastes their calendar (iCal) link. The Worker accepts only https (it rewrites `webcal://`), fetches it once to check that it is a calendar, and keeps it with a name; up to 5. It is not a sign-in to any account, but anyone with the link can read the timetable, so it is stored and shown like one: the setup page and `connector_status` show only its host.

**Where sign-ins are stored.** In the owner's `StudentVault` Durable Object in the student's own Cloudflare account: the chosen university, the Moodle token and site, the union cookies, the Panopto API client and tokens, timetable links, sign-ins in progress, and short-lived Moodle file IDs (at most 500, dropped when they expire). The same object holds the parsed timetable and the document cache. Each value is sent only to the site it belongs to. Tool results never contain tokens, cookies, client secrets or full calendar links, and setup-page errors blank out `token=` values.

**Renewal.** A daily cron trigger (`23 5 * * *`) calls `core_webservice_get_site_info` with the token and marks it invalid if Moodle rejects it, and refreshes the Panopto token so the connection stays in use. Moodle tokens usually last about 12 weeks (`tokenduration`, a site setting). The same run visits the union once, which keeps its session in use, refreshes the cookies and marks the sign-in ended if the union no longer shows a signed-in page: the union's Drupal session ends on the server after about two days without use, even though its cookie lasts about 23 days. When a sign-in has stopped working, the next tool call returns a private 2-hour setup link instead of data.

**Revoking.**

- **Forget all sign-ins** on the `/setup` page deletes everything in the vault, including timetable links and the document cache.
- Moodle → Preferences → Security keys → reset "Moodle mobile web service" cancels the token at Moodle.
- Deleting the API client in Panopto (User Settings, then API Clients) ends every Panopto token it issued.
- **Remove** next to a calendar on `/setup/timetable` deletes that link; resetting the link on the timetable site, where offered, makes old copies useless.
- Changing `PAIRING_SECRET` invalidates setup links and cookies (assistant grants are separate OAuth grants).
- Deleting the Worker in the Cloudflare dashboard ends all access through it. Use **Forget all sign-ins** first so the stored sign-ins are deleted as well.

## Forbidden approaches

Do not:

- treat the Moodle RSS token as an API/Web Services token;
- commit or paste a UCL password, cookie value, SSO assertion, sesskey or token into Git/chat/issues;
- commit browser profiles, cookie databases or storage-state dumps;
- put real university credentials into CI;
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
- Archimed Syracuse library catalogues: the portal's public JSON search service; no account credential.
- UCL Discovery: public repository record/OA-file access.
- Timetable: the student's own calendar link, a bearer secret kept in `<settings folder>/timetable.json` (mode 0600, written by `unicosm signin timetable`) or `UNICOSM_TIMETABLE_URL` on a computer, or in the `StudentVault`. No account sign-in.
- Library study spaces (Springshare LibCal): public booking pages, no credential; Unicosm never signs in to book.
