# Make Unicosm work at the student's university

You build the university-specific parts for the student. Work in this order and stop where the student's needs are met. Most universities need only step 1.

## 1. Use what already works: write a profile

| Module | Works where | What it needs |
|---|---|---|
| Moodle | any Moodle site with the Moodle mobile app enabled (most are), whatever the university calls it ("intranet", "campus", "VLE") | the Moodle address (check it with [how-it-works.md](how-it-works.md#moodle)) |
| Lecture recordings | Moodle sites that embed Panopto | nothing extra |
| Reading lists | Talis Aspire sites (common in the UK) | the Talis address, e.g. `https://<uni>.rl.talis.com` |
| Library search | Ex Libris Primo VE catalogues | Primo address, view ID (`vid`), tab, scope, institution name |
| Library search | Archimed Syracuse catalogues (common at French schools) | `"type": "syracuse"` and the catalogue address |
| Repository records | EPrints repositories (URLs like `/id/eprint/<number>/`) | the repository address |
| Students' Union | built for `studentsunionucl.org`; another union needs `unionUrl` plus the adjustments in [how-it-works.md](how-it-works.md#students-union-account) | the union site address |

A profile is a JSON file at `<settings folder>/profiles/<id>.json`, where `<id>` is lowercase letters, digits and dashes (for example `kings-college-london`). The settings folder is `%APPDATA%\unicosm` (Windows), `~/Library/Application Support/unicosm` (macOS) or `~/.local/share/unicosm` (Linux). If the student ran setup and chose "Somewhere else", a profile with their Moodle address already exists there; edit it rather than starting again.

The built-in UCL profile (`profiles/ucl.json` in the package or repository) is the reference:

```json
{
  "name": "UCL",
  "moodleUrl": "https://moodle.ucl.ac.uk",
  "timeZone": "Europe/London",
  "modules": ["recordings", "union", "readinglists", "library", "discovery"],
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
  "egressHosts": ["ucl.ac.uk", "panopto.eu", "studentsunionucl.org"]
}
```

Rules the loader checks: `name` and `moodleUrl` are required; every `...Url` must start with `https://`; if `library` is present it needs an `https://` `baseUrl`; `library.type` is `"primo"` (the default when left out) or `"syracuse"`; a Primo library also needs `vid` and `institutionName` (`tab` and `scope` are optional), a Syracuse library needs nothing else; `modules` and `egressHosts` are lists of strings. Leave out any key you don't have a verified value for. A module with no address stays off; never guess an address.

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
- **`egressHosts`:** only for an always-on setup that routes through a home connection; the university's own domains plus its Panopto domain.

Then:

1. Write the file (validate it as JSON).
2. Run setup again (`npx -y unicosm-mcp setup`, or `node dist/cli.js setup` in a clone), choose the university, and switch on the modules it now offers. Or set `UNICOSM_PROFILE=<id>` in `settings.env`.
3. Restart the Unicosm server and test one call per module (for example `reading_list_for_module` with one of the student's module codes, `library_search` for a known book). Report what worked.

## 2. Before building anything new: check the rules

Only when the student wants a system that no existing module covers and [how-it-works.md](how-it-works.md) can't adapt (for example a timetable, a different recordings platform, or a union site that works differently from UCL's). Before writing any code:

1. Read the site's **terms of use**.
2. Read the university's **IT acceptable use policy** (and the students' union's terms if it's a union site).
3. Read the site's **`robots.txt`**.
4. Look for an **official route first**: a public or student API, an official app sign-in (like Moodle's mobile app token), an export (iCal, CSV, RIS), or an integration the university documents.

Report what you found to the student, with links and the relevant wording quoted briefly.

**Stop and tell the student it can't be built** if:

- the terms or policy forbid automated access, scraping or third-party tools; or
- the only way in needs getting past bot protection, a CAPTCHA, rate limits or other access controls.

Don't look for workarounds in either case. If the rules are unclear, say so and suggest the student asks the university's IT service before going further.

## 3. Hard limits for any new module

- **Read-only.** No submitting, posting, booking, paying, enrolling or changing settings. Tools carry read-only annotations.
- **Only the student's own pages.** No reading other people's data, and no scraping public pages to collect information about other people.
- **Sign-in only through the university's normal page in a visible browser window**, done by the student. Never collect, type, log or store passwords. Keep only what the site returns (a token or a session) in the settings folder.
- **Identify Unicosm honestly.** Use the official app route or a normal browser the student signs in to; direct requests carry Unicosm's own `User-Agent`.
- **Light use.** One or two page loads per question. No crawling, no background polling, no bulk downloads.

## 4. Build it the way existing modules are built

Use the Students' Union module as the model: `src/providers/union.ts` (the provider) and `src/union/browser-client.ts` (the site client) in the repository. The pattern:

- **A provider class** with `register(server)` that registers each tool with `title`, `description`, a `zod` input schema and read-only annotations (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`).
- **Bounded output.** Return compact text or JSON, capped in size (the Union client caps page text at 40,000 characters and marks it `[truncated]`). Expose only the sections the student needs; leave out sensitive pages such as bank or contact details.
- **Clear sign-in errors.** When there is no session or it has expired, return an error that tells the student exactly which command to run (for example "Run `unicosm signin <module>` ..., then retry") and that the password is never stored.
- **Wiring.** A module name in `OPTIONAL_PROVIDERS` (`src/config.ts`), its address in the profile, registration in `src/index.ts` behind `enabled.has(...)`, a `signin` sub-command in `src/cli.ts` if it needs a browser sign-in, and a line in `status`.
- **Tests with saved pages.** Save the relevant pages as fixtures under `tests/fixtures/`, scrubbed of personal details (names, IDs, emails, student numbers, order numbers; replace with obvious fakes like `Student Example` or `900001`), and test the parser against them, like the `moodle-*.html` fixtures and their tests. Never commit real personal data or session files.
- Run `npm run check` (typecheck and tests) before handing it over.

## 5. Offer to share it

Ask the student whether to:

- **contribute it back** as a pull request to https://github.com/Playwhiteshark/unicosm: a new `profiles/<id>.json` (addresses only, no personal data) and/or the new module with its scrubbed tests, including in the description what you checked in step 2; or
- **keep it local**: the profile stays in their settings folder; a module stays in their own clone or fork.

Never open a pull request, push, or post anything without the student's explicit yes.
