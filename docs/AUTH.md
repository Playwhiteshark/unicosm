# Authentication decision record

## Current status

**Connector implementation chosen; UCL account credential path still needs a real-account proof.**

The user can authenticate to UCL Moodle in the browser. The normal Moodle token/security page currently exposes an **RSS token**. That token is for tokenized RSS access and is **not** a Moodle Web Services/API credential.

Do not use, store, paste or log the real RSS token during development.

## Implementation decision

The connector now uses the MIT-licensed `moodle-mcp@0.2.0` package as the Moodle protocol implementation instead of writing a second Moodle REST client.

UCL Study Connector launches the package locally as a child MCP process and exposes only this read-only subset:

```text
moodle_get_site_info      -> moodle_status
moodle_list_courses       -> moodle_courses
moodle_get_course         -> moodle_course_outline
moodle_list_resources     -> moodle_resources
moodle_download_file      -> moodle_fetch_resource
```

The package's broader assignment/grade/calendar/forum/etc. surface is deliberately **not** re-exported by UCL Study Connector.

A genuine Moodle Web Services/mobile token is supplied only through the local environment variable `UCL_MOODLE_TOKEN` (passed to the child as its expected `MOODLE_TOKEN`). `.env` is gitignored and `.env.example` contains names only.

The Moodle child is launched with the current Node executable and its installed `dist/server.js`, rather than relying on an npm executable shim. This avoids a class of PATH/shebang problems on Windows while still using the upstream package unchanged.

## Why this route

The reused Moodle MCP already implements the standard Moodle Web Services operations needed by V1 and handles selected-file downloads through opaque file IDs rather than exposing token-bearing file URLs to the parent/client. Reusing it keeps this project focused on UCL-specific routing, policy and composition.

The framework choice is therefore no longer blocked on authentication: Node/TypeScript + MCP v2 is a good fit for composing the existing TypeScript Moodle MCP while remaining compatible with older MCP child servers. Authentication can remain an isolated provider concern.

## Remaining goal for Issue #1

Against the actual UCL account, prove the smallest safe read-only path that can:

1. identify the authenticated Moodle user/site;
2. list enrolled courses;
3. retrieve one course's section/resource structure;
4. fetch one explicitly selected permitted resource;
5. do all of the above without leaking credential/session material into Git, normal logs, fixtures or assistant-visible output.

## Preferred path: genuine Moodle mobile/Web Services token

If UCL exposes a suitable student-facing token, use it with the existing child MCP. Candidate underlying Moodle functions include site info, enrolled-course listing, course contents and permitted file downloads; the exact available functions are determined by UCL's Moodle service configuration.

Local configuration:

```text
UCL_MOODLE_URL=https://moodle.ucl.ac.uk
UCL_MOODLE_TOKEN=<secret>
```

The secret must never be committed.

### SSO/mobile-launch lead

A separate MIT-licensed setup guide for another SSO-protected university Moodle documents a useful fallback when the normal token page shows **only an RSS token**: Moodle's mobile-app launch flow can, on some installations, complete normal SSO in the browser and redirect to a `moodlemobile://token=...` URI containing the Web Services token.

This is a **lead, not yet a UCL fact**. The referenced deployment used institution-specific SSO/browser behavior, so do not assume the exact route/browser works at UCL. The next local auth test may safely check whether UCL enables the standard Moodle mobile launch endpoint and whether it returns a mobile-service token after ordinary UCL SSO.

If tested:

- do not paste the resulting URI/token into chat, GitHub or logs;
- decode/store it only locally;
- verify it with a minimal site-info request;
- record only whether the method works and the non-secret procedure.

## Fallback path: local authenticated session transport

If UCL does not expose an appropriate Moodle Web Services/mobile credential, replace only the Moodle child/transport with a user-side local authenticated read layer.

Principles:

- sign in through normal UCL/Moodle SSO;
- keep browser/session state local;
- do not store the user's UCL password for automation;
- avoid brittle form/password replay;
- fetch only resources the user is entitled to access;
- prefer explicit/on-demand fetch to whole-site mirroring;
- preserve Moodle stable IDs/URLs/modified metadata;
- keep session/auth specifics behind the provider boundary so the rest of UCL Study Connector does not change.

## Forbidden approaches

Do not:

- treat the RSS token as a Moodle API token;
- ask the user to commit/paste a UCL password or token into source;
- commit browser cookies/session dumps;
- put real UCL credentials into CI;
- automate password replay against SSO merely to avoid an interactive login;
- capture credentials on a remote service solely for convenience;
- silently download all enrolled-course content during login/setup.

## Real-account verification procedure

### A. Token/mobile capability check

- inspect the authenticated Moodle UI only for supported service names/capabilities;
- if appropriate, test the standard mobile launch flow locally;
- record no secret values.

### B. Minimal child-MCP probe

With `UCL_MOODLE_TOKEN` set locally:

```powershell
npm run dev
```

Use an MCP client/Inspector to call, in order:

```text
moodle_status
moodle_courses
moodle_course_outline
moodle_resources
moodle_fetch_resource
```

Only the final call should fetch a selected file.

### C. Security check

Verify the token does not appear in:

- Git status/diff;
- normal stderr/stdout logs;
- returned MCP tool output;
- test fixtures;
- issue text/screenshots.

### D. Decision completion

Once proven, update this document with:

- actual working auth path;
- minimum service/functions observed;
- credential storage class/location (not value);
- expiry/refresh behavior;
- reset/revocation behavior;
- known UCL-specific limitations.

Close Issue #1 only when those real-account checks pass.

## Other providers

- ReadingLists@UCL uses public Talis endpoints and no user credential.
- UCL Explore uses the public Primo discovery endpoint through a pinned child MCP and no UCL user credential.
- UCL Discovery record/open-file access is public and restricted by the connector to its own host/path.
