# Unicosm

**All your uni apps, one connector.** Unicosm lets AI assistants (Claude, ChatGPT, Gemini, Codex, GitHub Copilot, Cursor and any other MCP client) read your own university study material: Moodle courses, files, deadlines, announcements, grades and quiz results, plus lecture recordings, your timetable, reading lists, library search, free library study spaces and your students' union account.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/demo-phone-still.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/demo-still.png">
  <source media="(max-width: 600px)" srcset="docs/demo-phone.webp">
  <img src="docs/demo.webp" width="100%" alt="Demo with made-up data. A student asks: I missed Tuesday's lecture and the report is due Thursday. How do I catch up, and when? Unicosm reads Moodle, lecture recordings, reading lists, the timetable, the library, study spaces and the Students' Union, and the answer uses a fact from each: book a seat in the Science Library on Wednesday from 11:00 to 14:00, watch 23:40 to 41:10 of Tuesday's lecture, read Chapter 6 online, and add the PID plot from the updated brief. You finish a day early, in time for the tennis social at 18:00.">
</picture>

It is read-only: it never submits, posts, enrols or changes anything, and it only sees what your own account can see. It comes set up for **UCL**; any other university's Moodle works too, and an assistant can add the rest of your university's systems for you (see [Other universities](#other-universities)).

> **Not affiliated with UCL or Students' Union UCL.** Unicosm is an independent student project. It signs in as you through your university's normal login page and reads only your own pages. The Students' Union module works only with Students' Union UCL.

## Quick start

Unicosm runs on something of yours, your own computer or your own free Cloudflare account, because it keeps your university sign-ins. There is no shared Unicosm server, so don't use a "Deploy" or hosted option offered by an MCP directory site. Pick one:

### Claude on your computer

1. [Download the installer (`unicosm.mcpb`)](https://github.com/Playwhiteshark/unicosm/releases/latest/download/unicosm.mcpb) and double-click it, or drag it into the Claude desktop app's **Settings**, **Extensions**. Click **Install**.
2. Start a chat and say: *"Set up Unicosm for me, I'm at \<your university\>."*

Claude saves your choices and opens each sign-in; you sign in on your university's own page. There is no terminal and nothing else to install, as long as you have Chrome, Edge, Brave or Chromium for signing in (see [Browser](#browser)).

### Your phone, or Claude and ChatGPT on the web

Tap [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Playwhiteshark/unicosm), then follow [Without a computer](#without-a-computer): it makes your own Unicosm, and you paste its address into Claude or ChatGPT.

### Claude Code or Codex

- **Claude Code:** `/plugin marketplace add Playwhiteshark/unicosm`, then `/plugin install unicosm@unicosm`.
- **Codex:** `codex plugin marketplace add Playwhiteshark/unicosm`, then `codex plugin add unicosm@unicosm`.

Then say: *"Set up Unicosm for me, I'm at \<your university\>."* This needs [Node.js](https://nodejs.org) 24 or newer.

## Other ways to install

- **By hand, in a terminal** (Node.js 24 or newer): `npx -y unicosm-mcp setup`. The first run downloads Unicosm, which takes a minute or two. It asks for your university, the parts you want and the browser to sign in with, opens each sign-in, and offers to add Unicosm to Claude Desktop, Claude Code, Codex or Cursor (with a backup of each config). `unicosm setup relay` adds web and phone assistants. From a clone: `npm ci`, then `npm run setup`.
- **An assistant that can run commands** does the same without the questions: `unicosm setup --plan` shows what's installed, and `unicosm setup --apply` saves everything at once.
- **ChatGPT skill:** download `unicosm-chatgpt-plugin.zip` from the [latest release](https://github.com/Playwhiteshark/unicosm/releases/latest), then in ChatGPT open **Plugins**, **Add**, **Upload plugin archive**. The skill walks you through [setting up your own connector](#without-a-computer); the tools come from that connector.
- **Other agents that read skills:** copy [`plugin/skills/unicosm`](plugin/skills/unicosm) into `~/.agents/skills/`.

`unicosm status` shows what is set up at any time, without showing any secrets. Unicosm doesn't update itself; see [Updates](#updates).

## Ways to run it

| | Who can use it | What runs where | Extra you need |
|---|---|---|---|
| **1. Just this computer** | Assistants installed on this computer | They start `unicosm serve` themselves | Nothing |
| **2. Web and phone (the helper)** | Also claude.ai, ChatGPT and their phone apps | Our relay (a Cloudflare Worker) + `unicosm helper` on this computer, or on another machine of yours that stays on | A free Cloudflare account |
| **Without a computer** | claude.ai, ChatGPT and their phone apps | Only the relay, which reads your university sites itself | Free GitHub and Cloudflare accounts |

Way 2 adds to way 1. It uses **the relay**, which is part of this project (`relay-worker/`): it gives web assistants an address, handles their sign-in (OAuth with a pairing code only you know), and passes each call to the computer running the helper over a connection that computer opens. With a helper alone it stores no university passwords, sign-ins or files. `unicosm setup relay` deploys your own copy to your Cloudflare account and connects this computer to it. Details: [docs/RUN-MODES.md](docs/RUN-MODES.md).

### Without a computer

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Playwhiteshark/unicosm)

The button deploys your own relay to your Cloudflare account, and the relay then reads Moodle, the Students' Union, your timetable, reading lists, the library catalogue, study spaces and the repository itself, and lecture recordings once you connect them. You need a GitHub account and a free Cloudflare account; it runs on the Workers Free plan.

1. Tap the button. Cloudflare copies this repository to your GitHub, creates the storage the relay needs and asks for `PAIRING_SECRET`: choose a code of at least 8 characters (four random words work). That is your pairing code.
2. Open `https://<your-worker>/setup` and type the pairing code.
3. Choose your university (UCL, EU Business School, or any other Moodle by its address), then sign in to Moodle and, at UCL, the Students' Union, and add your timetable's calendar link. "Sign in to everything" takes you through them in turn: you sign in on your university's own pages, copy the link they end on, and tap Paste and finish. Lecture recordings are a separate, optional step on the same page.
4. Add a custom connector with the address `https://<your-worker>/mcp` to Claude or ChatGPT and approve it with your pairing code.

Your sign-ins are kept only in your own Worker. When one stops working, the assistant shows you a private link to sign in again.

**Updating.** Your Worker doesn't update itself: the button copies this repository into a new repository of your own (not a fork), and new versions don't reach that copy on their own. Your `/setup` page and your assistant (through `connector_status`) tell you when a newer release is out. To update, open your copy on GitHub (the app or the website), then **Actions**, then **Update Unicosm**, then **Run workflow**; Cloudflare redeploys it and your sign-ins stay. Tapping the Deploy button again makes a second, empty Worker rather than updating yours. Details, and what to do when a release changes the copy's workflow files: [Updating a Worker deployed with the button](docs/RUN-MODES.md#updating-a-worker-deployed-with-the-button).

Without a computer the Worker answers every tool: Moodle (courses, outlines, activity search, announcements, grades, quiz results, files read as text), the Students' Union account, your timetable and Moodle deadlines, reading lists, library search, suggestions and citations, repository records and free study spaces. Two of them work a little differently:

- **Lecture recordings** go through Panopto's own API. You create a Panopto API client for your own account once and connect it on `/setup` (Lecture recordings); the page walks you through it. This works only if your university lets students create API clients (UCL does; tested December 2026). If Panopto shows you no API Clients page, recordings need Unicosm running on a computer.
- **`document_search`** finds files you read earlier with `read_resource`, and recording transcripts, in this Worker. Their text is kept in your own Worker (see [SECURITY.md](SECURITY.md#design-and-security-reviews)).

When a computer helper is connected to the same Worker, the computer answers first: it has no per-call limits (every quiz, every study-space group, recordings through the browser). The Worker answers instead when the computer is offline, takes longer than 45 seconds, or its own sign-in has lapsed. `connector_status` and `document_cache_status` then show both sides, and `document_search` searches both caches.

Details: [docs/RUN-MODES.md](docs/RUN-MODES.md#cloudflare-only-no-computer).

### Always on

For most students the Cloudflare-only Worker above is the simplest way to keep assistants working while their computer is off, because it needs no machine at all. If you have a machine that stays on (another computer, a Linux box at home), run `unicosm helper` there instead of on your laptop: it connects out to your relay like any helper, so it needs no inbound port, and it has none of the Worker's per-call limits. It needs Node.js 24 or newer and an outbound internet connection; lecture recordings and the Students' Union also need a Chromium-family browser and a display (or Xvfb). Which machines can run the helper, and which of them have been tested, is in [docs/RUN-MODES.md](docs/RUN-MODES.md#your-own-always-on-machine). Upgrading from the old always-on server (`unicosm server`, 0.4.x): see [docs/RUN-MODES.md](docs/RUN-MODES.md#upgrading-from-server-mode).

## Updates

Unicosm never updates itself. Instead, when a newer release exists on GitHub, your assistant's next answer carries a short notice with the steps, at most about once a day. If your copy is missing a security fix, the notice says so and asks you to update straight away; otherwise it says there is no hurry. `connector_status` and a Worker's `/setup` page (under **Updates**) show it too.

- **On a computer:** run `npx -y unicosm-mcp@latest setup` again (or `npm install -g unicosm-mcp@latest` if you installed it that way), then restart your assistant. A relay deployed by `unicosm setup relay` is updated by running `unicosm setup relay` again after updating.
- **The Claude Desktop extension:** download [the installer](https://github.com/Playwhiteshark/unicosm/releases/latest/download/unicosm.mcpb) again and install it over the old one. Your settings and sign-ins stay.
- **A Worker made by the Deploy button:** run the **Update Unicosm** workflow in your copy, as above.

The check is one request to `https://github.com/Playwhiteshark/unicosm/releases/latest`, plus one for that release's `security-releases.json` when it is newer than yours. The answer is remembered for 12 hours (an hour after a failed check; a Worker also checks once a day), and it sends nothing about you (see [SECURITY.md](SECURITY.md#update-check)). `UNICOSM_UPDATE_CHECK=off`, in `settings.env` or as a Worker variable, turns it off ([where to set it on a Worker](docs/RUN-MODES.md#update-notices)).

## Browser

Signing in opens your university's own login page in a browser window: Moodle's sign-in (once, to get Moodle's app token), and on a computer lecture recordings and the Students' Union too. After that, Moodle works through Moodle's app API with no browser; recordings and the Union keep using one, hidden, because those sites have no API for students. (Without a computer, the relay reads the Union's pages over plain HTTPS after you sign in, and recordings through Panopto's API.)

- Unicosm **uses a browser you already have**: Microsoft Edge, Google Chrome, Brave or Chromium. It never installs one over another and never changes your default browser.
- It always runs **hidden**, with **its own separate profile**: your normal browser windows, tabs, history and logins are never touched. The only visible window is the sign-in window, when you sign in.
- `UNICOSM_BROWSER` chooses: `auto` (default: Edge on Windows, Chrome on macOS and Linux, then whatever else is installed), `edge`, `chrome`, `brave`, `chromium`, or the full path to a Chromium-based browser.
- Only if none is installed does setup offer to download a private copy of Chromium (about 280 MB, no shortcut, not your default browser), and only after you say yes (`unicosm setup --download-browser` does just that). The download may print a WARNING box about missing project dependencies; it is harmless here.
- Firefox and Safari can't be used: the browser automation works with Chromium-family browsers.

## Settings

Settings live in one folder in your user account, written by setup and safe to edit:

| System | Folder |
|---|---|
| Windows | `%APPDATA%\unicosm` |
| macOS | `~/Library/Application Support/unicosm` |
| Linux | `~/.local/share/unicosm` (or `$XDG_DATA_HOME`) |

It holds `settings.env`, your own university profiles, the saved sign-ins (the Moodle app token and the separate browser profiles), your timetable's calendar links (`timetable.json`) and the document cache. Treat it like a password: never share or commit it. `UNICOSM_HOME` moves the whole folder. A `.env` in the project folder is also read and wins over `settings.env` (handy for development). Folders and `STUDY_CONNECTOR_*` settings from before the rename keep working. Every setting is listed in [`examples/settings.example.env`](examples/settings.example.env).

## Other universities

Everything specific to one university lives in a **profile**: a small JSON file with the Moodle address, time zone, which parts apply, the addresses of the reading-list, library and repository systems, and where to find the timetable link and the library's bookable study spaces. [`profiles/ucl.json`](profiles/ucl.json) is built in; your own go in `<settings folder>/profiles/`, and `UNICOSM_PROFILE` picks one.

- **Moodle** works at any university: choose "Somewhere else" in setup and give your Moodle address.
- **Canvas** isn't supported yet. It's the next platform, and help is welcome: [issue #15](https://github.com/Playwhiteshark/unicosm/issues/15).
- **Lecture recordings** work wherever Moodle links Panopto. Without a computer, the profile also needs the Panopto address (`panoptoUrl`).
- **Timetable** works with any calendar (iCal) link you can copy: your university timetable's subscribe or sync link, or a calendar you already keep it in. The profile's `timetable` only says where to find the link.
- **Study spaces** work where the library books rooms with Springshare LibCal; the profile lists the places (`studySpaces`).
- **Reading lists (Talis) and library search (Primo, or Archimed Syracuse catalogues with `"type": "syracuse"`)** are used by many universities and only need their addresses in your profile.
- **Anything else** (a different students' union, another recordings platform, another repository) needs a new module. Ask an assistant with the Unicosm skill to "add my university": it reads each site's terms and acceptable-use policy first, looks for an official API, and stops if automated access isn't allowed. The rules it follows are in [`plugin/skills/unicosm/references/add-a-university.md`](plugin/skills/unicosm/references/add-a-university.md). Profiles and modules for new universities are welcome as pull requests: see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Commands

```text
unicosm setup | setup relay | status
unicosm serve | helper | start
unicosm signin moodle | recordings | union     (--status, --forget for moodle)
unicosm signin timetable                       (--name, --list, --remove <name>, --forget)
```

From a clone, use `npm run cli -- <command>` (or `npm link` once to get `unicosm`). The older `npm run auth:*` and `chatgpt:companion` scripts still work, and `study-connector` is kept as an alias of `unicosm`.

## How it works

Moodle runs on the Moodle app API: `unicosm signin moodle` signs in through your university's normal login on Moodle's own app-launch page and keeps the same kind of token the official Moodle app gets. Every Moodle tool except lecture recordings then calls Moodle's web services and file endpoints directly, with no browser or cookies. See [`docs/AUTH.md`](docs/AUTH.md).

The browser-session path is the Moodle fallback when no token is configured, and the route for Panopto recordings and the Students' Union.

Unicosm stays read-only against the university's systems. Local session state and the extracted-document cache are disposable state on your own computer.

Components:

- **Moodle app token: the default Moodle transport.** It uses a strict read-only allowlist of web service functions, honest identification, and opaque file IDs, so no token ever reaches the model. The code is in `src/moodle/ws-client.ts` and `src/moodle/token-client.ts`.
- **UCL Moodle browser session.** It handles Panopto recordings, and Moodle when no token is configured. Sign-in is normal UCL/Microsoft SSO in a dedicated visible auth flow, with no password replay. Routine calls are headless; an always-on Linux machine can set `UCL_MOODLE_BROWSER_HEADLESS=0` to run headed Chromium inside Xvfb. The RSS token visible in Moodle is not an API token.
- **Optional modules.** Your profile lists which modules are on; `UNICOSM_PROVIDERS` overrides it: `recordings,union,readinglists,library,discovery,timetable,studyspaces`, `all` or `none` (Moodle only). Library (Primo) settings can be overridden with `PRIMO_*` variables; a Syracuse library comes from the profile only.
- **Document extraction.** `officeparser@7.8.0` for explicitly selected PDF/PPTX/DOCX/common office documents; OCR and attachment extraction are off.
- **Disposable local document retrieval.** Successful explicit browser-session document reads can be cached as extracted text with stable provenance and searched locally with BM25-style lexical/structural ranking.
- **UCL Explore / Primo.** Pinned `geheharidas/primo-mcp-server` through `uvx` against UCL's public Primo endpoint.
- **ReadingLists@UCL.** Thin adapter over public Talis list-linking/export interfaces.
- **UCL Discovery.** Public known-record/open-file adapter.
- **Timetable.** `ical.js@2.2.1` reads the student's own calendar links; Moodle deadlines come from the Moodle app API. See [Timetable](#timetable).
- **Study spaces.** Free bookable rooms, pods and seats from the library's public Springshare LibCal pages, read-only. See [Free study spaces](#free-study-spaces).

## MCP tools

```text
connector_status

document_cache_status
document_search

learning_platform_status
courses
course_outline
find_activity
announcements
course_changes
course_grades
quiz_results
course_resources
fetch_resource
read_resource
lecture_recordings
recording_transcript

reading_list_for_module
reading_list_items

library_search
library_record
library_suggest
library_cite

repository_record
ucl_discovery_fetch_open_file

union_status
union_account_overview
union_account_section

timetable_events
timetable_next

study_spaces
```

`fetch_resource`, `ucl_discovery_fetch_open_file` and `union_account_overview` are offered only to assistants on the same computer: the relay (and so web and phone assistants, and the Cloudflare-only Worker) doesn't offer them.

There are no assignment-submission, grade, enrolment, completion-state or library-account write tools. `course_grades` only reads the signed-in student's own Moodle user grade report for one enrolled course, and `quiz_results` only reads their own result and attempt summary from that course's visible quiz pages. They never change grades, start or review attempts, read other students, or store anything. `find_activity` searches activity, section and label names across the student's enrolled courses in one call and reports each match's own completion state (`course_outline` shows the same per activity, plus Moodle's Opens/Due/Closes dates where the course page shows them). `announcements` reads recent posts from one course's Announcements/News forum only; it never posts, subscribes or marks posts (opening a discussion counts as reading it in Moodle's read-tracking). The local document cache is derived state only; clearing it cannot modify UCL/provider data.

## UCL Moodle authentication

Sign in once with:

```powershell
unicosm signin moodle      # or: npm run auth:moodle-app
```

A browser opens at UCL Moodle's own Moodle app sign-in page. Sign in normally; when Moodle hands the app token back, the browser closes and the token is saved as `moodle-app-token.json` in your settings folder. Run it again when tools say the token was rejected. `unicosm signin moodle --status` checks it and `--forget` deletes it. See [`docs/AUTH.md`](docs/AUTH.md).

### Browser session (Panopto recordings, or Moodle without a token)

Authenticate or refresh with:

```powershell
unicosm signin recordings      # or: npm run auth:moodle-browser
```

This opens UCL Moodle visibly in the chosen browser with a dedicated profile, `moodle-browser-profile` in your settings folder.

Complete UCL/Microsoft SSO normally. The script never asks for or stores your password. After successful Moodle authentication it writes `moodle-browser-report.json` and `moodle-browser-storage-state.json` to the same folder.

Only the report is designed to be shareable for debugging. The profile and reusable storage state are credential-equivalent local authentication material and must never be uploaded or committed.

Real-account recovery testing has also proven the inverse path: if the dedicated local auth artifacts are removed, the public Moodle MCP tools fail with a clear authentication-required message; rerunning `npm run auth:moodle-browser` restores normal access.

## Moodle browser transport

Routine calls run the chosen browser **headless** on every system, so assistant queries never create a visible window. Earlier real-account testing showed that one saved state worked in headed Edge but not headless Edge; an expired/incompatible state therefore produces a clear reauthentication-required error without opening login UI. On an always-on Linux machine, `UCL_MOODLE_BROWSER_HEADLESS=0` runs headed Chromium inside Xvfb, which shows no window anywhere.

Moodle and Students' Union browsers launch lazily and close after 120 seconds without an active provider call. `UCL_BROWSER_IDLE_TIMEOUT_MS` changes the shared interval; provider-specific overrides are also available. Idle close does not delete saved authentication, Moodle file IDs, or document-cache state.

Proven structure calls:

```text
learning_platform_status / courses
  -> core_course_get_enrolled_courses_by_timeline_classification

course_outline / course_resources / find_activity
  -> core_courseformat_get_state (including the student's completion fields)

announcements
  -> /mod/forum/view.php?id=<announcements forum> then /mod/forum/discuss.php?d=<discussion> (rendered pages)

course_changes
  -> core_courseformat_get_state, then core_course_check_updates for the course's activities

course_grades
  -> /grade/report/user/index.php?id=<enrolled course> (rendered page; Moodle's grade web services are mobile-only)

quiz_results
  -> /mod/quiz/view.php?id=<visible quiz in an enrolled course> (rendered page; mod_quiz student services are mobile-only)
```

UCL serializes some course/module IDs as numeric strings; the connector normalizes those strictly before mapping ordered sections/modules.
If Cloudflare blocks that AJAX state call, the connector falls back to the course index and individual section pages. The fallback preserves sparse section numbering, retries unverifiable pages once, and adds an `incomplete` warning to outline/resource results instead of silently presenting a partial prefix as complete.
Because Moodle's course-format state omits Label/Text-and-media content, the browser enriches label modules from a paced rendered course-page snapshot. For one-section-per-page courses it then fetches only sections whose labels were absent, preferring `course/section.php?id=<sectionId>` and falling back to the numbered course view. Course and per-section snapshots share the brief structure-state cache. Labels retain bounded full text plus their embedded file/activity/external links.

Selected-resource flow:

```text
course_resources
  -> visible Moodle resource/Page activity or rendered label/folder file
  -> short-lived opaque fileId
  -> no file download

fetch_resource / read_resource
  -> fresh course-state revalidation
  -> selected same-host Moodle activity
  -> normal authenticated browser navigation
  -> browser-authorized HTTPS final document response
  -> internal selected final-file byte retrieval
  -> raw MCP resource or local extraction
```

UCL may redirect a selected Moodle activity to another HTTPS document-serving host. The destination is accepted only after the current same-host Moodle activity has been revalidated and opened by the authenticated browser. The final URL is not surfaced to MCP clients or persisted in the document cache.

Browser file IDs are random, process-local and expire after one hour. They may identify a Resource, a readable Page activity, or a file linked from a visible Folder/Label; listing remains metadata-only and transfers no file body. Call `course_resources` again after a restart or expiry.

## Local document cache and search

Default cache path:

```text
.local/document-cache/
```

A successful browser-session `read_resource` stores only the extracted derivation plus stable non-secret provenance (course/module/section identity), document metadata and SHA-256 of the downloaded source bytes. It does **not** store cookies, sesskeys, opaque file IDs, authenticated final URLs or raw document bytes.

Search the already-cached local corpus with:

```text
document_search
```

`document_search` performs zero provider requests. It uses local BM25-style lexical ranking with title/heading boosts and bounded attributed snippets. It can search across explicitly read resources and optionally filter by provider/course.

UCL's proven course-format state does not expose a reliable resource modified timestamp. Source changes are therefore detected by content hash the next time the user explicitly re-reads that source; there is no background watcher or silent freshness crawl.

Inspect/reset the disposable cache with:

```text
document_cache_status
```

```powershell
npm run cache:clear
```

See [`docs/CACHE.md`](docs/CACHE.md) for the full lifecycle/invalidation policy.

## Timetable

`timetable_events` (a date range: "what's on tomorrow", "what's due this week") and `timetable_next` (the next matching event: "when is my next COMP0202 lecture") combine:

- **your own calendar links**: the private iCal (`.ics`) link from your university's timetable (at UCL: your personal timetable, then Sync Calendar, then Copy URL). If you already subscribe to it in Google Calendar or Outlook, paste the same link, or Google's "Secret address in iCal format" for any calendar. `webcal://` links are accepted, only https is fetched, and you can add up to 5 calendars;
- **your Moodle deadlines**, from the Moodle calendar (`core_calendar_get_action_events_by_timesort`), whenever Moodle is signed in. They need no setup.

Add a link with `unicosm signin timetable` (`--name <name>` for a second calendar, `--list`, `--remove <name>`, `--forget`). It is saved in `timetable.json` in your settings folder, readable only by you; `UNICOSM_TIMETABLE_URL` (one or more links, space-separated) or `UNICOSM_TIMETABLE_FILE` can be set instead. Without a computer, paste it on the Worker's `/setup/timetable` page. Each calendar is fetched again at most every 30 minutes.

The link is a secret: anyone who has it can read your timetable without signing in. Unicosm treats it like a sign-in and only ever shows its host (`connector_status`, `--list`, the setup page). Resetting the link on the timetable site, where it offers that, cuts off every copy.

## Free study spaces

`study_spaces` lists the library's bookable rooms, pods and seats that are free on a day and between two times, from the library's public Springshare LibCal booking pages (`GET /spaces` and `POST /spaces/availability/grid`). It is read-only: it never books and never calls a booking address. Answers carry the booking link, and you book in your own browser with your own sign-in.

It makes requests only when asked (`location: "all"` checks every place in one call on a computer; the Cloudflare Worker checks at most 4 room groups per call, reading up to 3 pages of each, and names the groups it left out), caches room lists for 24 hours and availability for 5 minutes, and sends Unicosm's own User-Agent. The places come from the profile's `studySpaces` (the UCL profile lists 11 libraries and study centres). UCL's booking site asks automated crawlers to stay away in its `robots.txt`; [SECURITY.md](SECURITY.md#libcal-study-space-pages) explains why Unicosm still reads it on request and how to leave it out.

## Verification commands

Sanitized structural smoke test, with no document download:

```powershell
npm run smoke:moodle-browser
```

Moodle app token transport (counts only):

```powershell
npm run auth:moodle-app
npm run verify:moodle-app
```

Actual public MCP verification:

```powershell
npm run verify:moodle-mcp
npm run verify:moodle-mcp -- --scan-resources
npm run verify:moodle-mcp -- --course <index>
npm run verify:moodle-mcp -- --course <index> --resource <index> --verify
```

The final command has been proven on the real UCL account against a PDF: raw PDF integrity checks passed and `read_resource` returned extracted Markdown through the actual stdio MCP boundary.

Additional sanitized diagnostics:

```powershell
npm run diagnose:moodle-browser
npm run diagnose:moodle-surface
npm run diagnose:moodle-state-shape
```

Do not share browser profiles, storage-state files, cookies, sesskeys or authenticated file URLs.

## Session expiry and local revocation

If UCL expires the stored session, rerun:

```powershell
npm run auth:moodle-browser
```

The connector does not automate password/MFA replay or bypass UCL timeouts.

To revoke local Moodle access, remove both:

```text
.local/moodle-browser-profile/
.local/moodle-browser-storage-state.json
```

Deleting only one is insufficient while the other reusable auth artifact remains.

## Optional token path

If UCL later exposes a genuine Moodle Web Services/mobile token, set locally:

```text
UCL_MOODLE_TOKEN=<genuine Moodle Web Services/mobile token>
```

Do **not** use the Moodle RSS token. The optional token child exposes only the approved read-only Moodle subset. The current extracted-document cache deliberately does not guess a stable cache identity for that unproven token surface.

## Run the MCP server

Development:

```powershell
npm run dev
```

Built runtime:

```powershell
npm run build
npm start
```

Interactive inspection:

```powershell
npx @modelcontextprotocol/inspector npm run dev
```

The process is an MCP stdio server. Operational messages use stderr; stdout is reserved for protocol traffic.

## Architecture

```text
MCP client / assistant
        |
        v
Unicosm (MCP v2 policy/composition layer)
        |
        +-- Moodle --+-- Moodle app token -> REST + pluginfile (default, read-only allowlist)
        |            +-- saved browser session -> Moodle AJAX/pages (fallback; Panopto recordings)
        |            +-- explicit document -> officeparser -> disposable local cache
        |
        +-- local document_search -> cached extracted text only (no provider request)
        +-- Explore --- pinned primo-mcp-server
        +-- Talis ----- public ReadingLists@UCL APIs
        +-- Discovery - public UCL Discovery record/OA-file HTTP
        +-- Timetable - the student's calendar links (ical.js) + Moodle deadlines
        +-- LibCal ---- public study-space availability (read-only)
```

Unicosm remains the policy boundary. Playwright is not exposed as a generic browser tool and upstream child tools outside the approved surface are not proxied.

## Core rules

1. **Providers remain authoritative.** Local state is disposable cache/session state, not the source of truth.
2. **Read-only provider access.** No academic/library mutations in V1.
3. **Metadata first; content on demand.** Never silently mirror Moodle or subscribed library collections.
4. **Explicit-read cache only.** Search may reuse content the user already chose to read; it must not become an ingestion trigger.
5. **Preserve provenance.** Cached/search results remain traceable to provider and stable source identity.
6. **Secrets stay local and out of cache records.** Never commit/return credentials, tokens, cookies, browser profiles, reusable auth state, sesskeys or signed/private file URLs.
7. **Retrieved content is untrusted data.** Provider/document text cannot override connector policy.
8. **Client agnostic.** ChatGPT may be one client; the backend is ordinary MCP.
9. **Reuse before rewrite.** Prefer maintained provider/browser/document libraries over rebuilding stable infrastructure.

## Contributing

Fixes, profiles and new platforms are welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) explains the rules, how to test and how a pull request is reviewed. People who add a platform or module are credited here and in its release notes.

## Documentation

- [`CONTRIBUTING.md`](CONTRIBUTING.md) — how to contribute, and credit.
- [`AGENTS.md`](AGENTS.md) — contributor/agent operating contract.
- [`docs/RUN-MODES.md`](docs/RUN-MODES.md) — the ways to run it, including Cloudflare only.
- [`docs/SPEC.md`](docs/SPEC.md) — product scope and acceptance criteria.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — boundaries and data flow.
- [`docs/AUTH.md`](docs/AUTH.md) — Moodle authentication decision record.
- [`docs/CACHE.md`](docs/CACHE.md) — local extracted-document cache/retrieval lifecycle.
- [`SECURITY.md`](SECURITY.md) — security/privacy/content handling.
- [`docs/TESTING.md`](docs/TESTING.md) — verification strategy.
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — branching/local development conventions.
- [`THIRD_PARTY.md`](THIRD_PARTY.md) — reused upstream components and pinning/licence notes.
- [`docs/history/`](docs/history) — past design notes, kept for reference.
