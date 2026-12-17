# How each module works, and what to change for another university

Read this when the student's university is close to one Unicosm already supports but differs in a detail. Each module comes in three parts:
- how Unicosm reaches the site;
- what is the same everywhere;
- which parts are specific to one site, where those parts live in the code, and how to check a new site from public pages.

Change only the site-specific parts; the conventions in step 3 of [add-a-university.md](add-a-university.md) describe how modules are built. The last two sections cover the Cloudflare-only Worker and the differences that come up most often between universities.

## Moodle

**How it reaches the site.**
- **Sign-in:** `unicosm signin moodle` uses Moodle's own mobile-app sign-in (`src/auth/moodle-app.ts`).
  - It opens `<launchurl>?service=moodle_mobile_app&passport=<random>&urlscheme=moodlemobile` in a visible browser window, where `<launchurl>` usually ends in `/admin/tool/mobile/launch.php`.
  - The student signs in as they normally would. Moodle finishes with a link of the form `<scheme>://token=<base64>`.
  - Unicosm keeps the token from that link and checks that the link answers its own request, using the passport.
- **Reading data:** every read is a call to `<moodle>/webservice/rest/server.php` with that token, limited to the read-only list `READ_ONLY_FUNCTIONS` in `src/moodle/ws-client.ts`.
- **Files:** downloaded through `<moodle>/webservice/pluginfile.php`.

**The same everywhere:** the web-service calls, grades, quizzes, announcements and activity search. These are standard Moodle functions, so they work on any Moodle site that allows the mobile app.

**What varies, and how to check it from public pages:**

- **The name.** Universities often call Moodle something else, such as "intranet", "campus", "VLE" or a brand name. You can still tell it's Moodle:
  - `<address>/login/index.php` is the sign-in page;
  - the page source contains `M.cfg`;
  - `<address>/webservice/rest/server.php` exists.

  The Moodle address is the part before `/login/`.
- **Whether the mobile app is allowed.** POST `[{"index":0,"methodname":"tool_mobile_get_public_config","args":{}}]` with `Content-Type: application/json` to `<address>/lib/ajax/service-nologin.php`. This needs no sign-in. In the answer:
  - `enablewebservices` and `enablemobilewebservice` are both `1` where the Moodle app is allowed. If either is `0`, the university has switched off the interface the Moodle tools use.
  - `launchurl` is the sign-in address Unicosm opens. It already reads this value.
  - `typeoflogin` `2` or `3`: the app signs in through a browser (single sign-on). `1`: the app shows its own username and password form, which posts to Moodle's `login/token.php`. The browser sign-in (`launch.php`) works in both cases.
  - `showloginform` `1`: the site has a plain username/password form. The Worker's setup page then also offers a username and password form, which it sends once to `login/token.php` with `service=moodle_mobile_app`.
- **Branded apps.** Some universities publish their own copy of the Moodle app. The signs:
  - `tool_mobile_androidappid` is set to something other than `com.moodle.moodlemobile`; or
  - `tool_mobile_setuplink` points to the university's own app.

  Such a site can force its own link scheme (Moodle's `forcedurlscheme`), so the final link starts `<their-scheme>://token=` rather than `moodlemobile://`. Unicosm accepts any scheme, in the sign-in window, in `--paste` and on the Worker's setup page. If the window still doesn't finish, use the paste sign-in:
  1. The student opens `<launchurl>?service=moodle_mobile_app&passport=<any random letters>&urlscheme=moodlemobile&confirmed=1` in their normal browser and signs in. `confirmed=1` makes Moodle show a page with a link instead of trying to open the app.
  2. They copy the link under "Click here if the app does not open automatically" (or similar wording).
  3. They run `unicosm signin moodle --paste` in a terminal and paste the link there themselves, not into chat.

  The terminal paste reader has no passport to compare against, so it skips that check; the Worker's setup page starts its own sign-in, so it does check the passport.
- **Bot protection in front of Moodle.** Some sites put Moodle behind a bot check. The web-service address is usually exempt, so the Moodle tools still work. A page or file can still be blocked; Unicosm reports that as a bot check ("challenge") with the address, so the student can open it themselves.

## Lecture recordings (Panopto)

**How it reaches the site** (`src/moodle/browser-client.ts`, `panoptoListing` and `panoptoTranscript`):
- A hidden browser with its own profile signs in to Moodle (`unicosm signin recordings`).
- For a course, Unicosm finds the course's Panopto block: a module named `panoptocourseembed` in the course contents.
- It opens that module's course section page, which launches Panopto inside the page.
- Inside Panopto it reads the folder ID, lists the folder's sessions through `/Panopto/Services/Data.svc/GetSessions`, and downloads captions from `/Panopto/Pages/Transcription/GenerateSRT.ashx`.

**Varies:**
- **How Panopto is added to courses.** This code expects the `panoptocourseembed` activity. A university that adds Panopto as a Moodle block or as a plain external tool (`lti`) needs a different way to find the folder. Look at the module names in `moodle_course_outline` for a course that has recordings.
- **The Panopto host.** It is taken from the embedded frame, so no setting is needed on a computer.

**The Worker version** (`relay-worker/src/builtin/panopto.ts`, Cloudflare only) uses Panopto's own REST API instead of a browser, with an API client the student creates for their own Panopto account:
1. On `/setup/recordings` the student creates the API client in Panopto (their name, User Settings, API Clients; type "Server-side Web Application"; CORS origin = the Worker's address; redirect URL `https://<their-worker>/setup/recordings/callback`) and pastes its Client ID and Secret.
2. The Worker sends them to Panopto's `/Panopto/oauth2/connect/authorize` (authorization code with the client secret and a one-time state; Panopto refuses PKCE for this client type; scopes `openid api offline_access`); Panopto redirects back and the Worker keeps a refresh token, refreshed daily by the cron.
3. For a course it searches Panopto folders (`/Panopto/api/v1/folders/search`) for the Moodle course code or name, preferring this year's folder, and lists that folder's sessions.
4. Captions: `/Panopto/api/v1/auth/legacyLogin` turns the token into a web session for `GenerateSRT.ashx`.

It needs `panoptoUrl` in the profile (the Panopto site, e.g. `https://<uni>.cloud.panopto.eu`). Whether students may create API clients is a per-university Panopto setting: if the student sees no API Clients page under User Settings, it is off and recordings need a computer. A course whose Panopto folder is named differently from its Moodle course may not be found. It was tested at UCL in December 2026.

## Reading lists, library search, repository records

All three are plain public requests with no sign-in, so they work wherever the site exposes the same public interface.
- **Reading lists:** Talis Aspire `<base>/modules/<code>.json` and list exports (`src/providers/talis.ts`).
- **Library search:** the Ex Libris Primo VE public search, `<host>/primaws/rest/pub/pnxs` (`src/providers/primo.ts`).
- **Library search (Syracuse):** the Archimed Syracuse portal's JSON search service, `POST <host>/Portal/Recherche/Search.svc/Search` (`src/library/syracuse.ts`). The catalogue's own pages sit behind Syracuse's browser check; this service doesn't.
- **Repository records:** EPrints record pages, `<base>/id/eprint/<n>/` (`src/providers/discovery.ts`).

Use [add-a-university.md](add-a-university.md) for the profile values.

**Varies:**
- **Talis:** the module code format. Some universities add a year or campus suffix, so test one real module code.
- **Primo:** which `tab` and `scope` give the "everything" search.
- **Repository:** whether it is EPrints at all (DSpace and Pure repositories look different and need a new module).

## Students' Union account

Built for Students' Union UCL (`studentsunionucl.org`). It has three parts:
- `src/auth/union-browser.ts` (sign-in);
- `src/union/browser-client.ts` (reading);
- `src/providers/union.ts` (the tools).

**How it works:**

1. **Sign-in.** `unicosm signin union` opens a visible browser with a dedicated profile (`union-browser-profile` in the settings folder) at the union site.
   - The student signs in themselves. At UCL that's "Login via UCL", which hands over to the university's Microsoft sign-in.
   - The code polls until the page shows it is signed in, then saves the browser session (storage state) to the settings folder.
   - It never sees the password. Deleting the profile folder signs Unicosm out.
2. **Signed-in check** (`assertAuthenticated`). On every call the hidden browser loads the union home page. It counts as signed in when:
   - the page stays on the union host; and
   - the path isn't a login page (`/user/login` or `/login-options`); and
   - the page shows one of: a logged-in `body` class, a `/user/logout` link, or a "My account" link.
3. **Account page.** It follows the link whose text is "My account" (same host only).
4. **Sections** (`union_account_section`). On the account page it follows the link whose text exactly matches a label in `SECTION_LABELS`:
   - memberships, bookings, tickets, orders;
   - "courses & training" or "courses";
   - submissions, elections, saved.

   `union_account_overview` (on a computer only; the relay and the Worker don't offer it) also lists the account's tabs, found by the selectors in `accountNavigation`.
5. **Output.** It returns the text of the page's `main` (or `#main-content`, or `[role=main]`), capped at 40,000 characters. Profile-edit, bank-detail, contact-preference and self-definition pages are deliberately not offered.

**Specific to UCL's site (Drupal), and what to change for another union:**

| Assumption | Where | What to check on the other site |
|---|---|---|
| Site address | profile `unionUrl` (or `UCL_UNION_URL`) | Setting `unionUrl` in the student's profile is enough to switch the module on and point it at another site. |
| Login page paths `/user/login`, `/login-options` (sign-in also treats `/saml` and `/simplesaml` as login pages) | `assertAuthenticated`, `authSnapshot` | The path the site sends signed-out visitors to. |
| Signed-in markers: logout link `/user/logout`, "My account" link, `logged-in` body class | `assertAuthenticated`, and `authSnapshot` in `union-browser.ts` | What appears only when signed in: the logout link's path, the account link's wording ("My account", "My profile", "Account", "Dashboard"…). |
| The account page is reached through a link reading "My account" | `ensureAuthenticated` | The account link's text and whether it stays on the same host. |
| Section link labels | `SECTION_LABELS`, `KNOWN_ACCOUNT_LABELS` | The exact wording of the account menu items. Add the other site's labels next to UCL's rather than replacing them. |
| Account tab selectors | `accountNavigation` | Where the account menu lives in the page. |
| Main-content selectors | `boundedMainText` | Whether the site uses `main`, `#main-content` or `[role=main]`. |
| Wording "Students' Union UCL", "Log in with UCL" | tool titles and descriptions in `src/providers/union.ts`, error messages in both union files | The union's real name and the name of its sign-in button. |

How to find these values without guessing:
- **Public pages:** the login page, the response headers (for example `x-generator: Drupal …`) and the page source show the platform and the login paths.
- **Signed-in pages:** ask the student, after they've signed in in their own browser, what the account menu is called and which items it lists. If a parser needs the real page, ask the student to save it, then scrub it into a fixture as described in [add-a-university.md](add-a-university.md).
- **Many unions on one platform:** unions that run on the same platform usually share paths and labels. One adapted label set often covers all of them; note which platform you tested.

**The Worker version** (`relay-worker/src/builtin/union.ts`, Cloudflare only) uses the same markers and section labels (`UNION_SECTIONS`) but plain HTTP with a cookie jar instead of a browser, and a paste-back sign-in:
1. It opens the union's sign-in start (`unionSigninPath` in the profile, `/ucl-login/start` at UCL; otherwise the sign-in link it finds on `/user/login`), keeps the union's cookies, and gives the student the university sign-in address it was redirected to, changed to `response_mode=fragment`.
2. The student signs in and lands back on the union's site with `#code=...` in the address; they copy that address and paste it.
3. The Worker sends the code and state to the union's return address (`redirect_uri`) with its own cookies, so the state matches, and checks it is signed in.

Why the fragment: with the union's default `response_mode=query`, the union's own return page receives the code first, can't match the state (the student's browser doesn't have the Worker's cookies), shows "could not log you in" and redirects to the home page, so the code is used up and gone from the address. Anything after `#` never reaches the union's server, and browsers keep it across the union's redirect, so the student lands on the home page (still signed out) with `#code=…` at the end of the address. Tapping the union's own Log in button at that point starts a separate sign-in and loses the code; the setup page says not to.

How to check another union: open its sign-in start without following redirects and look at the Microsoft (or other) authorize address. If it is OpenID Connect or OAuth with `response_type=code`, the fragment change works as long as the identity provider accepts `response_mode=fragment` (Microsoft Entra does; most OpenID Connect providers do). A SAML sign-in (which returns by a form POST) has no address to paste; such a site works with the browser sign-in on a computer. A daily visit keeps the session in use (Drupal ends idle sessions after about two days, even though its cookie lasts about 23 days).

A university with no separate union site (or whose union account lives inside Moodle or the university portal) has nothing for this module to read; that would be a different module.

## Timetable

**How it works** (`src/timetable/`): the student's own calendar (iCal, `.ics`) links, fetched over https (`webcal://` is rewritten) and parsed with `ical.js`, plus their Moodle deadlines from `core_calendar_get_action_events_by_timesort`. Up to 5 links, refreshed at most every 30 minutes. On a computer the links are in `<settings folder>/timetable.json` (`unicosm signin timetable`); in the Worker they're in the `StudentVault` (`/setup/timetable`).

**The same everywhere:** any calendar that publishes an iCal link works, including Google Calendar ("Secret address in iCal format") and Outlook calendars. Moodle deadlines work wherever the Moodle tools do.

**Varies:** where the university's timetable shows its link ("Subscribe", "Sync", "Export", "iCal", "Add to calendar"), and how events are titled. Put the student-facing directions in the profile's `timetable.help` and the timetable site in `timetable.url`. The module code is guessed from titles with a pattern like `COMP0202`; a university with a different code format gets events without a module code, which still match by title words. A timetable that only offers a PDF or a signed-in web page has no link to use.

## Library study spaces

**How it works** (`src/library/libcal.ts`, `src/library/study-spaces.ts`): Springshare LibCal's public pages, `GET <base>/spaces?lid=<location>&gid=<group>` (an HTML page whose inline script lists the bookable items) and `POST <base>/spaces/availability/grid` (JSON slots). Read-only: booking endpoints are never called and booking checksums are dropped. Groups are checked 4 at a time; on a computer one call can check every group (`location: "all"`), while the Worker stops at 4 groups and 3 availability pages each per call and lists the rest under `skipped`. Room lists are cached 24 hours, availability 5 minutes.

**Varies:** the LibCal address, and which locations (`lid`) and groups (`gid`) are bookable spaces. To find them, open the library's room-booking page: its address is `https://<host>/spaces?lid=<number>`, the page's location and category drop-downs give each `lid` and `gid`, and the booking link students use is the profile's `bookingUrl`. Check the site's `robots.txt` and terms and tell the student what they say (see step 2 of [add-a-university.md](add-a-university.md)). Libraries that book rooms with another system (Skedda, Resource Booker, their own pages) need a new module.

## The Cloudflare-only Worker

Code: `relay-worker/src/builtin/`. Once a university is chosen on `/setup`, `runtime.ts` answers tools inside the Worker (a connected computer helper answers first; see `relay-worker/src/routing.ts`):
- **Moodle** (`moodle.ts`): the same web-service calls and token client as the local server, with the token from the setup page. Selected files are converted to text with Workers AI `toMarkdown` (free for documents), up to 25 MB per file.
- **Document cache** (`documents.ts`): the text of files read with `moodle_read_resource` and of recording transcripts, in SQLite FTS5 tables in the vault, for `document_search` (at most 300 documents / 40 million characters, oldest dropped first).
- **Recordings** (`panopto.ts`): through the student's own Panopto API client, as described above.
- **Union** (`union.ts`): as described above.
- **Timetable** (`timetable.ts`): the shared timetable code, with the links from the setup page.
- **Reading lists, library, repository, study spaces** (`public.ts`): the same Talis and Discovery handlers as the local server; Primo VE search, record, suggestions and citations (`src/library/citations.ts`, ported from primo-mcp-server); Syracuse search; and LibCal study spaces.

There is no list of computer-only tools. When a computer helper is connected, the computer answers first; the Worker answers when the computer is offline, takes longer than 45 seconds, or can't answer that call (a lapsed sign-in, a module switched off there, no calendar link). `connector_status` and `document_cache_status` then show both sides, and `document_search` searches both caches.

Sign-ins, timetable links, the document cache and short-lived file IDs live in the owner's `StudentVault` Durable Object (`vault.ts`); a relay serves one student. The `/setup` pages (`pages.ts`) open with the pairing code or with a signed link valid for 2 hours (`links.ts`), which tool errors include when a sign-in is missing. A cron (`23 5 * * *`) checks the Moodle token, visits the Union and refreshes the Panopto token daily (`dailyCheck`).

Free-plan limits that shape the code: about 10 ms of CPU per request (waiting on the network doesn't count), 50 subrequests per request, 100,000 requests a day. `moodle_find_activity` across many courses is the heaviest call. To stay inside them the Worker caps some calls where a computer doesn't: 10 quizzes per `moodle_quiz_results`, 4 room groups (3 pages each) per `study_spaces`, and the newest 150 recordings per `moodle_recordings`.

The Worker reports its `version` in `connector_status` and, when a newer release exists, an `update` notice (also on `/setup`, under Updates); `src/updates.ts` does the check. A copy made by the Deploy button is updated with its Update Unicosm workflow (`scripts/update-from-release.mjs`).

Some sites treat Cloudflare's addresses differently from a home connection: a site behind its own bot check may challenge the Worker (UCL Discovery sometimes does) or block it outright, and a few block Cloudflare's own browser service. The tools report this with the address, so the student can open the page themselves.

## Differences between universities

What tends to vary, and how to tell from public pages:

| Area | Common variants | Supported now | How to tell |
|---|---|---|---|
| Moodle name | "Moodle", "intranet", "campus", "VLE", a brand name | all (it's still Moodle) | `/login/index.php`, `M.cfg` in the page source |
| Moodle sign-in | single sign-on (Microsoft, Google, Shibboleth/SAML, CAS), or Moodle's own form | all, through `launch.php`; plain form also through `login/token.php` | public config `typeoflogin`, `showloginform`, `identityproviders` |
| Moodle app | standard app or the university's own branded app | both | public config `tool_mobile_androidappid`, `tool_mobile_setuplink` |
| Bot check in front of Moodle | none, Cloudflare, another vendor | web service usually exempt | a "Just a moment" or "checking your browser" page on `/login/index.php` |
| Recordings | Panopto, Echo360, Kaltura, YuJa, Moodle-hosted video | Panopto (`panoptocourseembed` on a computer; in the Worker, where students may create Panopto API clients) | module names in `moodle_course_outline`; API Clients under Panopto's User Settings |
| Timetable | iCal subscribe/sync link, PDF only, signed-in web page only | any iCal link | a "Subscribe", "Sync" or "iCal" option on the student's timetable |
| Study-space booking | Springshare LibCal, Skedda, other booking systems | LibCal | the booking page's address (`/spaces?lid=` is LibCal) and footer |
| Reading lists | Talis Aspire, Ex Libris Leganto, lists inside Moodle | Talis | the reading list site's address and footer |
| Library catalogue | Ex Libris Primo VE, Archimed Syracuse, EBSCO EDS, ProQuest Summon, OCLC WorldCat Discovery, Koha and other OPACs | Primo VE, Syracuse | the catalogue's address (`/discovery/search?vid=` is Primo VE), page footer, the JSON its pages load |
| Repository | EPrints, DSpace, Pure | EPrints | record addresses (`/id/eprint/`, `/handle/`, `/portal/en/publications/`) |
| Students' union site | Drupal (UCL), MSL and other union platforms, or none | UCL's Drupal site | response headers (`x-generator`), login path, page source |
| Union sign-in | university single sign-on (OpenID Connect, SAML), union's own accounts | OpenID Connect returning a code in the address; browser sign-in on a computer for others | where "log in" sends the browser, and whether it comes back with `code=` in the address |

