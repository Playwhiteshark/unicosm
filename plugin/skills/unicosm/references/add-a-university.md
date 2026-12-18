# Make Unicosm work at the student's university

You build the university-specific parts for the student. Work in this order and stop when the student has what they need. Most universities need only step 1.

## 0. Check the university first

```sh
npx -y unicosm-mcp setup --check <Moodle address, university website or student email domain>
```

It looks at public pages only (one request per system, nothing signed in) and answers per system: `works` (with the value to use), `find` (Unicosm supports this kind of system but couldn't find its address: look it up below or ask the student), `new-code` (a system Unicosm doesn't read yet, with a rough difficulty) or `not-possible` (with why). It also gives a `profileDraft` with only the values it verified. After the Moodle sign-in, add `--courses` to see which recording system the student's courses link to (it reads course outlines only).

Tell the student the result in plain words: what works now, what you can add with a profile entry, what would need new code and roughly how much, and what can't work. Offer to do the profile entries straight away, and to try new code where the difficulty is small or medium. The repository's `docs/COMPATIBILITY.md` lists every system and the universities tested so far.

## 1. Use what already works: write a profile

| Module | Works where | What it needs |
|---|---|---|
| Moodle | any Moodle site with the Moodle mobile app enabled (most are), whatever the university calls it ("intranet", "campus", "VLE") | the Moodle address (check it with [how-it-works.md](how-it-works.md#moodle)) |
| Lecture recordings | Moodle sites that embed Panopto | nothing extra on a computer; `panoptoUrl` for the Cloudflare-only Worker (which also needs the university to let students create Panopto API clients) |
| Timetable | any timetable or calendar with an iCal link; Moodle deadlines everywhere | nothing; `timetable.help` and `timetable.url` only tell the student where to copy the link |
| Reading lists | Talis Aspire sites (common in the UK) | the Talis address, e.g. `https://<uni>.rl.talis.com` |
| Library search | Ex Libris Primo VE catalogues | Primo address, view ID (`vid`), tab, scope, institution name |
| Library search | Archimed Syracuse catalogues (common at French schools) | `"type": "syracuse"` and the catalogue address |
| Repository records | EPrints repositories (URLs like `/id/eprint/<number>/`) | the repository address |
| Study spaces | libraries that book rooms with Springshare LibCal | `studySpaces`: the LibCal address, booking link and the bookable locations and groups |
| Students' Union | built for `studentsunionucl.org`; another union needs `unionUrl` plus the adjustments in [how-it-works.md](how-it-works.md#students-union-account) | the union site address |

A profile is a JSON file at `<settings folder>/profiles/<id>.json`, where `<id>` is lowercase letters, digits and dashes (for example `kings-college-london`). The settings folder is `%APPDATA%\unicosm` (Windows), `~/Library/Application Support/unicosm` (macOS) or `~/.local/share/unicosm` (Linux). If the student ran setup and chose "Somewhere else", a profile with their Moodle address already exists there; edit it rather than starting again.

The built-in UCL profile (`profiles/ucl.json` in the package or repository) is the reference:

```json
{
  "name": "UCL",
  "moodleUrl": "https://moodle.ucl.ac.uk",
  "timeZone": "Europe/London",
  "modules": ["recordings", "union", "readinglists", "library", "discovery", "timetable", "studyspaces"],
  "readingListsUrl": "https://ucl.rl.talis.com",
  "library": {
    "baseUrl": "https://ucl.primo.exlibrisgroup.com/primaws/rest/pub",
    "vid": "44UCL_INST:UCL_VU2",
    "institutionName": "UCL",
    "tab": "Everything",
    "scope": "MyInst_and_CI"
  },
  "discoveryUrl": "https://discovery.ucl.ac.uk",
  "unionUrl": "https://studentsunionucl.org",
  "panoptoUrl": "https://ucl.cloud.panopto.eu",
  "timetable": {
    "help": "In UCL's online timetable, open your personal timetable, choose Sync Calendar, then Copy URL. It is the same link you may already have added to Google Calendar or Outlook.",
    "url": "https://timetable.ucl.ac.uk"
  },
  "studySpaces": {
    "type": "libcal",
    "baseUrl": "https://library-calendars.ucl.ac.uk",
    "bookingUrl": "https://library-calendars.ucl.ac.uk/r",
    "advanceDays": 3,
    "locations": [
      { "lid": 692, "name": "Science Library", "groups": [{ "gid": 5420, "name": "Single Study Pods" }, { "gid": 5421, "name": "Group Study" }] }
    ]
  }
}
```

(`locations` is cut to one place here; the real file lists 11.)

Rules the loader checks: `name` and `moodleUrl` are required; every `...Url` must start with `https://`; if `library` is present it needs an `https://` `baseUrl`; `library.type` is `"primo"` (the default when left out) or `"syracuse"`; a Primo library also needs `vid` and `institutionName` (`tab` and `scope` are optional), a Syracuse library needs nothing else; `studySpaces.type` must be `"libcal"` with an `https://` `baseUrl` and `locations` as a list of `{ "lid": <number>, "name": "...", "groups": [{ "gid": <number>, "name": "..." }] }` (`bookingUrl` and `advanceDays` are optional); `timetable` is an object whose `help` is text and whose `url`, if given, starts with `https://`; `modules` is a list of strings. The module names are `recordings`, `union`, `readinglists`, `library`, `discovery`, `timetable` and `studyspaces`. Leave out any key you don't have a verified value for. A module with no address stays off; never guess an address.

Finding the values, from public pages only:

- **Moodle:** the address of the student's Moodle front page, without a trailing slash (the part before `/login/index.php`). Confirm the mobile app is allowed with the public check in [how-it-works.md](how-it-works.md#moodle).
- **Students' Union:** the union site's home page address, as `unionUrl`. Then check the site against the table in [how-it-works.md](how-it-works.md#students-union-account) before switching the module on.
- **Reading lists:** search the web or the library site for "reading lists" + the university; Talis sites are usually `https://<code>.rl.talis.com` or a `readinglists.<uni>.ac.uk` alias. Use the `rl.talis.com` form if both exist.
- **Library (Primo VE):** open the university's library catalogue search. Its address looks like `https://<host>/discovery/search?vid=44ABC_INST:VIEW&tab=Everything&search_scope=MyInst_and_CI`. Then `baseUrl` is `https://<host>/primaws/rest/pub`, `vid` is the `vid` value, `tab` is the `tab` value, `scope` is the `search_scope` value. Use the university's short name as `institutionName`.
- **Library (Archimed Syracuse):** the catalogue's own pages show Syracuse's browser check ("Vérification de votre navigateur", "Protégé par Syracuse") to scripts, and record pages have addresses like `https://<host>/Default/doc/SYRACUSE/<number>/<title>`. Unicosm doesn't use the pages: it calls the portal's JSON search service, `POST https://<host>/Portal/Recherche/Search.svc/Search`, which has no browser check. To confirm a catalogue is Syracuse, that service answers a search such as `{"query":{"QueryString":"marketing","ResultSize":5,"Page":0,"ScenarioCode":"DEFAULT","FacetFilter":"{}","ForceSearch":true}}` (sent as `application/json`) with `{"success":true,"d":{"Results":[...]}}`. Then the profile's library is:

  ```json
  "library": { "type": "syracuse", "baseUrl": "https://library.example-school.fr" }
  ```

  Only `library_search` is available for Syracuse (no `library_record`, `library_suggest` or `library_cite`), and it needs no uv. Results carry title, creators, date, publisher, ISBN, the catalogue's document type, a link to the record page and any online-access links; shelf availability is not in the search results.
- **Repository:** the EPrints repository's home page address. Check that a record page looks like `<address>/id/eprint/<number>/`.
- **Recordings without a computer (`panoptoUrl`):** the Panopto site's address, the part before `/Panopto/` when the student opens a recording (for example `https://<uni>.cloud.panopto.eu` or `https://<uni>.hosted.panopto.com`). Whether students may create API clients only shows once signed in (User Settings, API Clients); ask the student to look.
- **Timetable (`timetable`):** find where the university's timetable offers a calendar feed ("Subscribe", "Sync", "Export", "iCal") from its help pages, and write `help` as one or two sentences in the student's terms: where to click and what to copy. `url` is the timetable site. Never put a student's own calendar link in a profile: it is private.
- **Study spaces (`studySpaces`):** on the library's room-booking page, a LibCal site has addresses like `https://<host>/spaces?lid=<number>`. `baseUrl` is `https://<host>`; each location's `lid` and its room groups' `gid` values are in the page's location and category drop-downs; `bookingUrl` is the page students book from; `advanceDays` is how far ahead bookings open, if the library says. List only groups students can book (rooms, pods, seats, desks). Read the site's `robots.txt` and terms first and tell the student what they say (step 2).

Then:

1. Write the file (validate it as JSON).
2. Apply it: `npx -y unicosm-mcp setup --apply --university <id>` (`--modules` to choose; the default is the profile's `modules`). The guided `setup` works too.
3. Restart the Unicosm server and test one call per module (for example `reading_list_for_module` with one of the student's module codes, `library_search` for a known book). Report what worked.

On Cloudflare only (no computer), the Worker reads the profile from, in order: the Worker variable `UNICOSM_PROFILE_JSON` (the whole profile as JSON), the variable `UNICOSM_PROFILE` (the id of a bundled profile), or the university chosen on its `/setup` page. To offer a new profile on the setup page, add the file to `profiles/` in the student's GitHub copy and to `BUNDLED_PROFILES` in `relay-worker/src/builtin/profiles.ts`; Cloudflare redeploys on the push. The Union in the Worker can also take `unionSigninPath`, the path that starts the union's university sign-in (`/ucl-login/start` at UCL); without it the Worker looks for the sign-in link on `/user/login`.

## 2. Before building something new: find the best way in

When the student wants a system no existing module covers and [how-it-works.md](how-it-works.md) can't adapt (another recordings platform, a room-booking system other than LibCal, a union site that works differently), look at how the site can be reached before writing code. Routes that the site itself offers to apps are the most stable, so check, roughly in this order:

1. **An official API or app sign-in.** A documented student API, an OAuth client the university or vendor lets users create (Panopto, for example, lets users create API clients), or the token route the site's own mobile app uses (like Moodle's).
2. **An export or feed.** iCal calendars, CSV or RIS exports, RSS.
3. **The JSON the site's own pages call.** Many catalogues and portals load their data from a JSON service (Syracuse's search service is one); the browser's network tab shows it.
4. **The pages themselves**, read with the student's own session.

Also note what the site says about automated access (its terms of use, the university's IT policy, `robots.txt`) and whether it puts a bot check in front of the route you'd use. Tell the student what you found, with links and the relevant wording, so they can decide; it doesn't settle the technical choice for you.

## 3. How Unicosm modules are built

These are the conventions the existing modules follow, so a new module fits in with them:

- **Read tools.** Tools fetch and return information; they carry read-only annotations. Unicosm has no write tools.
- **The student's own account.** A module reads what the signed-in student can see.
- **Sign-in on the site's own page**, by the student: a visible browser window on a computer, or a paste-back sign-in on the Worker's setup page. The module keeps what the site returns (a token or session) in the settings folder or the Worker's `StudentVault`.
- **A plain `User-Agent`.** Direct requests send Unicosm's own (`Unicosm/0.1`).
- **Light use.** One or two requests per question, no crawling or bulk downloads. This also keeps a module inside the Cloudflare free plan (50 subrequests and about 10 ms of CPU per request) if it should run in the Worker.

## 4. Build it the way existing modules are built

A module that should also work on Cloudflare only needs a fetch-only client (no browser): write it as a pure function that takes `fetchImpl` (like `src/library/syracuse.ts`), call it from the local provider, and from `relay-worker/src/builtin/` for the Worker (`public.ts` for modules without sign-in, like `study_spaces`; `moodle.ts`, `union.ts`, `panopto.ts` and `timetable.ts` for ones that keep a sign-in or link in the vault; routing in `runtime.ts`). Code that should be shared word for word, like `src/timetable/service.ts`, takes where its state lives as parameters. Call `fetch` unbound (`(input, init) => fetch(input, init)`); Workers reject `fetch` called as a method of another object.

Use the Students' Union module as the model: `src/providers/union.ts` (the provider) and `src/union/browser-client.ts` (the site client) in the repository. The pattern:

- **A provider class** with `register(server)` that registers each tool with `title`, `description`, a `zod` input schema and read-only annotations (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`).
- **Bounded output.** Return compact text or JSON, capped in size (the Union client caps page text at 40,000 characters and marks it `[truncated]`). Expose only the sections the student needs; leave out sensitive pages such as bank or contact details.
- **Clear sign-in errors.** When there is no session or it has expired, return an error that tells the student exactly which command to run (for example "Run `unicosm signin <module>` ..., then retry") and that the password is never stored.
- **Wiring.** A module name in `OPTIONAL_PROVIDERS` (`src/config.ts`) and in setup's `MODULE_TEXT` and `supportedModules` (`src/setup/wizard.ts`), its address in the profile (checked in `validateProfile`, `src/profiles.ts`), registration in `src/index.ts` behind `enabled.has(...)`, the tool names in `PRODUCTION_TOOL_NAMES` (`src/chatgpt/production-tool-policy.ts`) and in a `relay-worker/src/relay-*-tools.ts` file if web assistants should reach it, a `signin` sub-command in `src/cli.ts` if it needs a sign-in or a secret link, and a line in `status`.
- **Tests with saved pages.** Save the relevant pages as fixtures under `tests/fixtures/`, scrubbed of personal details (names, IDs, emails, student numbers, order numbers; replace with obvious fakes like `Student Example` or `900001`), and test the parser against them, like the `moodle-*.html` fixtures and their tests. Never commit real personal data or session files.
- Run `npm run check` (typecheck and tests) before handing it over.

## 5. Offer to share it

Ask the student whether to:

- **contribute it back** as a pull request to https://github.com/Playwhiteshark/unicosm: a new `profiles/<id>.json` (addresses only, no personal data) and/or the new module with its scrubbed tests, including in the description what you found in step 2; or
- **keep it local**: the profile stays in their settings folder; a module stays in their own clone or fork.

Never open a pull request, push, or post anything without the student's explicit yes.
