# How each module works, and what to change for another university

Read this when the student's university is close to one Unicosm already supports but differs in a detail. Each module comes in three parts:
- how Unicosm reaches the site;
- what is the same everywhere;
- which parts are specific to one site, where those parts live in the code, and how to check a new site from public pages.

Change only the site-specific parts. Keep the rules in [add-a-university.md](add-a-university.md) (read-only, the student signs in themselves, bounded output) whatever you change.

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
  - `enablewebservices` and `enablemobilewebservice` must both be `1`. If either is `0`, the Moodle module can't work there; tell the student.
  - `launchurl` is the sign-in address Unicosm opens. It already reads this value.
  - `typeoflogin` `2` or `3` means the app signs in through a browser, which is the case Unicosm's sign-in was built for. `1` means the app shows its own username and password form. Unicosm hasn't been tested against such a site, so say so if sign-in fails there.
- **Branded apps.** Some universities publish their own copy of the Moodle app. The signs:
  - `tool_mobile_androidappid` is set to something other than `com.moodle.moodlemobile`; or
  - `tool_mobile_setuplink` points to the university's own app.

  Such a site can force its own link scheme, so the final link starts `<their-scheme>://token=` rather than `moodlemobile://`. The automatic sign-in window only watches for `moodlemobile://`, so there it may never finish. Use the paste sign-in instead:
  1. The student opens `<launchurl>?service=moodle_mobile_app&passport=<any random letters>&urlscheme=moodlemobile&confirmed=1` in their normal browser and signs in. `confirmed=1` makes Moodle show a page with a link instead of trying to open the app.
  2. They copy the link under "Click here if the app does not open automatically" (or similar wording).
  3. They run `unicosm signin moodle --paste` in a terminal and paste the link there themselves, not into chat.

  The paste reader accepts any scheme. It has no passport to compare against, so it skips that check.
- **Bot protection in front of Moodle.** Some sites put Moodle behind a bot check. The web-service address is usually exempt, so the Moodle tools still work. A page or file can still be blocked; Unicosm reports that as a challenge and doesn't try to get round it.

## Lecture recordings (Panopto)

**How it reaches the site** (`src/moodle/browser-client.ts`, `panoptoListing` and `panoptoTranscript`):
- A hidden browser with its own profile signs in to Moodle (`unicosm signin recordings`).
- For a course, Unicosm finds the course's Panopto block: a module named `panoptocourseembed` in the course contents.
- It opens that module's course section page, which launches Panopto inside the page.
- Inside Panopto it reads the folder ID, lists the folder's sessions through `/Panopto/Services/Data.svc/GetSessions`, and downloads captions from `/Panopto/Pages/Transcription/GenerateSRT.ashx`.

**Varies:**
- **How Panopto is added to courses.** This code expects the `panoptocourseembed` activity. A university that adds Panopto as a Moodle block or as a plain external tool (`lti`) needs a different way to find the folder. Look at the module names in `moodle_course_outline` for a course that has recordings.
- **The Panopto host.** It is taken from the embedded frame, so no setting is needed.

## Reading lists, library search, repository records

All three are plain public requests with no sign-in, so they work wherever the site exposes the same public interface.
- **Reading lists:** Talis Aspire `<base>/modules/<code>.json` and list exports (`src/providers/talis.ts`).
- **Library search:** the Ex Libris Primo VE public search, `<host>/primaws/rest/pub/pnxs` (`src/providers/primo.ts`).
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

   `union_account_overview` also lists the account's tabs, found by the selectors in `accountNavigation`.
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

Keep these when adapting:
- the student signs in themselves in a visible window;
- only the saved session is kept;
- read-only, same-host navigation only, bounded text;
- sensitive pages are left out;
- the rules check in step 2 of [add-a-university.md](add-a-university.md) comes first.

A university with no separate union site (or whose union account lives inside Moodle or the university portal) has nothing for this module to read. Say so rather than adapting it to a different kind of site.
