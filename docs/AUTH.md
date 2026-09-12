# Authentication decision record

## Current status

**Connector implementation chosen; UCL account access is now being proven through the browser session path.**

The user can authenticate to UCL Moodle in a normal browser. UCL's own guidance does not support the Moodle mobile app, and the normal Moodle token/security page exposes an **RSS token**, not a Moodle Web Services/API token.

Do not use, store, paste or log the real RSS token during development.

## Implementation decision

The connector keeps two Moodle transport paths behind the same provider boundary:

1. **Web Services token path** — reuse `moodle-mcp@0.2.0` unchanged if UCL ever exposes a genuine student Moodle Web Services/mobile token.
2. **Local browser-session path** — preferred UCL fallback/current investigation. Use a dedicated local Playwright browser profile, let the user complete UCL/Microsoft SSO interactively, and reuse only the resulting local authenticated browser state.

The browser path does **not** store or replay the user's UCL password and does not read the user's normal Brave profile.

## Existing token-capable path

When `UCL_MOODLE_TOKEN` is present, UCL Study Connector launches the MIT-licensed `moodle-mcp@0.2.0` package locally and exposes only this read-only subset:

```text
moodle_get_site_info      -> moodle_status
moodle_list_courses       -> moodle_courses
moodle_get_course         -> moodle_course_outline
moodle_list_resources     -> moodle_resources
moodle_download_file      -> moodle_fetch_resource
```

The package's broader assignment/grade/calendar/forum/etc. surface is deliberately **not** re-exported.

A genuine Moodle Web Services/mobile token is supplied only through local environment variable `UCL_MOODLE_TOKEN`. `.env` is gitignored. The RSS token visible in UCL Moodle is not valid for this purpose.

## Why browser-session auth is now preferred for UCL

UCL officially directs users to browser Moodle rather than the Moodle mobile app. Combined with the observed Security Keys page exposing only an RSS token, there is not currently enough evidence to treat Moodle mobile/Web Services credentials as an available UCL student feature.

The normal browser login already supports UCL's Microsoft/SSO/MFA path. Reusing that authenticated local session therefore avoids inventing credential flows that UCL does not advertise.

The browser transport is built on Microsoft's `playwright-core` rather than custom browser automation infrastructure. The initial auth/probe command uses an installed browser channel (Microsoft Edge by default on Windows), a dedicated profile under ignored local state, and normal interactive login.

## Browser auth/probe command

From the project checkout:

```powershell
npm run auth:moodle-browser
```

The command:

1. creates/opens a dedicated profile at `.local/moodle-browser-profile` by default;
2. opens `https://moodle.ucl.ac.uk/my/courses.php` visibly;
3. lets the user complete UCL/Microsoft SSO manually;
4. waits until Moodle itself looks authenticated;
5. probes course-page structure and the normal REST endpoint without downloading course files;
6. writes a sanitized local report to `.local/moodle-browser-report.json`;
7. closes the browser cleanly, leaving the authenticated profile for later connector use.

The report intentionally omits:

- cookies and browser storage values;
- Moodle sesskey values;
- username/user display name;
- course titles;
- document contents.

The **profile directory itself is sensitive authentication state**. It is gitignored and must never be uploaded, pasted into chat, committed, or used as a test fixture.

Optional local overrides:

```text
UCL_MOODLE_BROWSER_CHANNEL=msedge
UCL_MOODLE_BROWSER_PROFILE=.local/moodle-browser-profile
```

On Windows `msedge` is the default because Edge is normally already installed. No browser binary is downloaded by this project.

## What the first real-account probe must answer

The initial browser probe should establish, without collecting private content:

- can a dedicated browser profile complete UCL SSO and remain logged in after restart;
- does `/my/courses.php` expose stable `/course/view.php?id=...` links;
- what broad section/activity structure is present on a real UCL course page;
- what Moodle module types appear (`resource`, `page`, `folder`, `url`, `book`, etc.);
- whether direct `pluginfile.php` links appear in course markup or only after opening an activity;
- whether the standard REST endpoint exists even though browser authentication alone is not a Web Services token.

Use those observations to implement the smallest read-only browser transport. Do not guess UCL DOM/API behavior before seeing the sanitized probe.

## Browser transport design constraints

When the browser-backed provider is added, it must:

- keep the current public MCP tool names so other providers/clients do not change;
- launch only from the dedicated profile, never scrape a normal personal browser profile;
- use normal UCL/Microsoft interactive sign-in when refresh is needed;
- never store or replay the UCL password;
- keep cookies, localStorage, sessionStorage and Moodle sesskey values out of MCP output/logs;
- prefer Moodle's own stable IDs/URLs over visual selectors where possible;
- fetch only explicitly selected resources;
- restrict authenticated resource requests to expected Moodle hosts/paths unless a URL activity is intentionally returned as metadata;
- preserve provider provenance;
- treat session expiry as `authentication required`, not as an empty result;
- permit clearing the dedicated profile to revoke local connector access.

## Token/mobile route remains optional evidence, not the plan

A standard Moodle mobile token could still theoretically exist even when the app is unsupported, but there is currently no reason to make the user install the app or chase mobile-launch behavior first.

If a genuine UCL Web Services token is later discovered through a supported route, the existing `moodle-mcp` child remains the preferred protocol implementation because it avoids duplicating Moodle REST/file logic.

Do not use username/password requests against `/login/token.php` for UCL SSO and do not automate Microsoft credentials.

## Forbidden approaches

Do not:

- treat the RSS token as a Moodle API token;
- ask the user to commit/paste a UCL password, cookie or token into source/chat/issues;
- commit browser profiles, storage-state files or cookie dumps;
- put real UCL credentials into CI;
- automate password replay against UCL/Microsoft SSO;
- attach to or copy the user's ordinary browser profile merely for convenience;
- capture credentials on a remote service;
- silently download all enrolled-course content during login/setup.

## Real-account verification sequence

### A. Browser auth/structure probe

```powershell
npm run auth:moodle-browser
```

Inspect/share only the generated sanitized `.local/moodle-browser-report.json` if debugging is needed.

### B. Implement browser-backed read adapter

After the report proves the real UCL structure, add read-only equivalents for:

```text
moodle_status
moodle_courses
moodle_course_outline
moodle_resources
moodle_fetch_resource
moodle_read_resource
```

The token-backed child should remain available when a genuine token is configured.

### C. Security verification

Verify that authenticated/session material does not appear in:

- Git status/diff;
- normal stderr/stdout logs;
- returned MCP tool output;
- generated sanitized report;
- tests/fixtures;
- issue text/screenshots.

### D. Completion

Close Issue #1 only after the real browser-backed path can list courses, inspect one course, enumerate resources, fetch/read one explicitly selected permitted resource, survive a normal process restart, and document session refresh/reset behavior.

## Other providers

- ReadingLists@UCL uses public Talis endpoints and no user credential.
- UCL Explore uses the public Primo discovery endpoint through a pinned child MCP and no UCL user credential.
- UCL Discovery record/open-file access is public and restricted by the connector to its own host/path.
