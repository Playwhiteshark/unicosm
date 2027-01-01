# Troubleshooting Unicosm

Start with facts, not guesses:

```sh
npx -y unicosm-mcp status
```

(or `unicosm status` if installed globally, or `node dist/cli.js status` in a clone). It shows the settings folder and file, the way to run (local or helper), the Moodle site, whether there is a Moodle sign-in, which modules are on, which browser is used and found, the recordings and Union sign-ins, the timetable's calendar links (by name only) and how many study-space places the profile lists, whether `uv` is found, and the relay settings. It never shows secrets. From inside an assistant, `connector_status` gives the same picture for the running server, plus its `version` and, when a newer release is out, an `update` field.

Sign-in commands open a visible browser window and wait for the student. Run them in a terminal the student can see.

On Cloudflare only (no computer), there is no `status` command: call `connector_status` and open `https://<their-worker>/setup`, which shows the university and each sign-in's state. See [Cloudflare only](#cloudflare-only-no-computer) below.

## The server doesn't start or the tools don't appear

- **npx can't fetch the package.** Check the network and `npm config get registry` (it should be https://registry.npmjs.org/). As a fallback, use a clone and `node <clone>/dist/cli.js serve` as the server command (see [setup.md](setup.md), step 0).
- **Node too old.** `node --version` must be 22 or newer.
- **Claude Desktop:** the simplest fix for any start-up problem is the extension, [`unicosm.mcpb`](https://github.com/Playwhiteshark/unicosm/releases/latest/download/unicosm.mcpb), which needs no Node.js or `npx`. Remove the `unicosm` entry from `claude_desktop_config.json` first, or every tool shows twice. If a part's tools are missing after setup in the chat, start a new chat, then try quitting Claude fully.
- **"spawn npx ENOENT" (Claude Desktop on a Mac, or another app started from the Dock).** The app's PATH has no Homebrew or nvm folder, so it can't find `npx`. Run `npx -y unicosm-mcp@latest setup --apply --assistants claude-desktop` (it writes npx's full path and a PATH), or edit the config by hand: `command` set to the output of `which npx`, plus `"env": { "PATH": "<that folder>:/usr/bin:/bin" }`. Then quit and reopen the app.
- **First start is slow.** `npx` downloads the package the first time, and the assistant may give up before it finishes. Run `npx -y unicosm-mcp status` once in a terminal to fill the cache, then reconnect the server (Claude Code: `/mcp`, then reconnect; other apps: restart).
- **Server started but nothing printed.** That's correct: in `serve` mode stdout is the MCP channel. Errors go to stderr, which the assistant's MCP log shows.

## "Moodle rejected the connector's Moodle app token (expired or reset)" or "No Moodle app token configured"

1. `npx -y unicosm-mcp signin moodle` (check first with `--status`). The student signs in to Moodle normally in the window that opens.
2. Restart or reconnect the Unicosm server in the assistant. The server reads the token when it starts, so a running server keeps the old one until restarted.
3. If the token keeps being rejected, `npx -y unicosm-mcp signin moodle --forget`, then sign in again.

A token is tied to one Moodle address. If the student changed the Moodle address in setup, they need a new sign-in.

## The Moodle sign-in window never finishes after the student signs in

The university may use its own branded copy of the Moodle app, which changes the link Moodle ends with. Check with the public config call in [how-it-works.md](how-it-works.md#moodle), then use the paste sign-in described there (`signin moodle --paste`). If the public config shows `enablemobilewebservice` as `0`, the university has switched the app's interface off, so there is no token to get.

## Recordings: "browser session is not authenticated" / "not usable or has expired" / "No ... browser authentication state exists"

`npx -y unicosm-mcp signin recordings`, sign in normally, then retry. Restart the server if the retry still fails.

## Students' Union: "Students' Union UCL is not authenticated locally" or "session expired"

`npx -y unicosm-mcp signin union`, choose "Log in with UCL", finish the normal UCL sign-in, then retry. The module is built for Students' Union UCL; for another union see [how-it-works.md](how-it-works.md#students-union-account).

## A tool error contains a setup link

On a Cloudflare-only Worker, an error can include a private setup link (it works for 2 hours). Show it to the student exactly as given. They open it on any device, sign in again on the Worker's `/setup` page, then retry. If it has expired, retry the tool to get a new one, or open `/setup` and type the pairing code.

## Timetable: "No timetable calendar link is set up yet" or a link "answered HTTP 4xx" / "didn't return a calendar"

- No link yet: `npx -y unicosm-mcp signin timetable --page` on a computer (opens a local page where the student pastes the link, not in chat; without `--page` it asks in the terminal), or `/setup/timetable` on the Worker. Moodle deadlines still come back meanwhile. Restart the server after adding a link only if it was set through `UNICOSM_TIMETABLE_URL`; the saved file is read on each call.
- A link that stopped working was probably reset or turned off on the timetable site: copy a fresh one, then `signin timetable` again with the same `--name` (or Remove and add it on `/setup/timetable`).
- "didn't return a calendar" means the link opens a web page rather than the calendar feed. The student needs the subscribe/sync/iCal link, not the address of the timetable page.
- `npx -y unicosm-mcp signin timetable --list` shows the saved calendars by host only. If it says `UNICOSM_TIMETABLE_URL` decides the calendars, change that setting instead.

## Study spaces: "the booking site didn't answer normally"

The library's LibCal site refused or changed its answer (for example a 403 or 429). Unicosm doesn't retry; give the student the booking link from the answer and try again later. "No study-space location matches" lists the places to choose from.

## "Unknown or expired fileId"

File IDs from `course_resources` are short-lived. Call `course_resources` again and use the new ID.

## No browser found ("No Chromium-family browser", "No browser at ...", "Brave is not installed in a known location")

Every sign-in opens a Chromium-family browser (Edge, Chrome, Brave or Chromium): Moodle's once, and recordings and the Union also while they work. Safari and Firefox can't be used.

- Run `npx -y unicosm-mcp setup --download-browser` (a private Chromium, about 280 MB, no shortcut, not made default; a WARNING box about project dependencies is harmless), or install Chrome or Edge, then sign in again. With the Claude Desktop extension, install Chrome or Edge.
- Without any browser, `signin moodle --paste` takes the app link Moodle ends on instead (see [how-it-works.md](how-it-works.md#moodle)).
- The browser choice is `UNICOSM_BROWSER` in `settings.env` (`auto`, `edge`, `chrome`, `brave`, `chromium`, or a full path to the browser program).

## Library tools missing or failing

Library search for Primo catalogues runs a pinned Python tool through `uv`; Syracuse catalogues need nothing extra (`status` shows `Library catalogue: Syracuse at <address>`). `status` shows `Library tool (uv): missing` if it isn't installed. Install uv from https://docs.astral.sh/uv/getting-started/installation/, then restart the server. The first library call can be slow while `uvx` downloads the tool. Everything else works without uv.

## A module's tools aren't there

Modules are switched on in setup (`UNICOSM_PROVIDERS` in `settings.env`: `all`, `none`, or a comma list of `recordings,union,readinglists,library,discovery,timetable,studyspaces`; when it isn't set, the profile's `modules` list applies). A module stays off, whatever that setting says, when the university profile has no address for it: reading lists need `readingListsUrl`, library needs `library`, Discovery needs `discoveryUrl`, the Union needs `unionUrl`, study spaces need `studySpaces`. Add the address to the profile (see [add-a-university.md](add-a-university.md)), run setup again to switch the module on, then restart the server.

## "University profile ... was not found" or "University profile ...: needs a ..."

`UNICOSM_PROFILE` (in `settings.env`) names a profile that doesn't exist, or the profile file is invalid. Profiles are looked up first in `<settings folder>/profiles/<name>.json`, then in the built-in `profiles/` folder. The message names the problem (for example `"moodleUrl" must be an https:// address`). Fix the file, or run setup again and choose a university.

## Web or phone assistant: "helper not connected" or tools time out

The relay forwards calls to the computer running `unicosm helper`.

- Is the computer on and is the helper running? Start it with `npx -y unicosm-mcp helper` (or `unicosm start`) and watch for a "connected to relay" line. "relay disconnected; retrying" means it can't reach the relay; check the internet connection and the relay address.
- `status` should show `Helper settings: present`. If `missing`, run `setup relay` again from the clone.
- If setup was asked to start the helper at login: Windows uses a Task Scheduler task, macOS a LaunchAgent, Linux a systemd user service. Check that it's enabled.
- "Local connector is missing required tools" means the helper's local server doesn't offer one of the core tools (status, document cache, Moodle); usually the computer's code is older or newer than the relay. Update both and redeploy the relay with `setup relay`.
- "<tool> is not switched on for this university/profile" is expected when that module (recordings, Union, reading lists, library, Discovery, timetable, study spaces) is off in this setup; the helper still runs. Switch the module on with `unicosm setup` if the university has it, then restart the helper.

## Relay pairing problems

- The pairing code is set when the relay is first deployed and saved as `UCL_RELAY_PAIRING_SECRET` in `settings.env` in the settings folder. Tell the student where it is; don't print it into chat.
- The connector address must end in `/mcp`: `https://<their-relay>/mcp`.
- `setup relay` uses the `relay-worker/` folder that ships in the npm package and in a clone. If it says the folder is missing, update the package or use a clone.
- Wrangler sign-in problems are between the student and Cloudflare: run `npx wrangler login` in `relay-worker/` and retry.

## Cloudflare only (no computer)

- **The setup page says "Not ready".** The Worker has no `PAIRING_SECRET` (or it's under 8 characters). Set it in the Cloudflare dashboard: Workers & Pages > the Worker > Settings > Variables and Secrets, as a secret. Then reload.
- **A button-deployed Worker lacks a newer feature or fix, or `/setup` says an update is available.** The Deploy button makes a copy, not a fork, so it never updates by itself. On GitHub (the app or the website): open the copy, then **Actions**, then **Update Unicosm**, then **Run workflow** (leave the version empty for the latest). Cloudflare redeploys the push in a minute or two and the sign-ins stay. Deploying the button again makes a second, empty Worker instead.
- **No "Update Unicosm" under Actions.** The copy was made before Unicosm 0.3.0, so it has neither the workflow nor its script. The first update has to be done with git on a computer, as in the repository's docs/RUN-MODES.md, "Updating a Worker deployed with the button"; after that the workflow is there. If Actions are switched off for the copy, switch them on in the copy's Settings, then Actions.
- **The Update Unicosm run says the release changes files in `.github/workflows`.** GitHub doesn't let a workflow change workflow files, so those were left as they were; the rest of the update went through. Copy the changed files from the release by hand (docs/RUN-MODES.md explains how).
- **The Update Unicosm run fails.** Read its log on GitHub. "Couldn't read the latest release" or "wasn't found" means GitHub or the release couldn't be reached; run it again later or give a version such as `v0.4.0`. (A run whose log says "Already on vX.Y.Z" succeeded: there was nothing to update.)
- **The Deploy button's build failed.** Open the build log in the Cloudflare dashboard (the Worker > Deployments, or Builds). A missing `PAIRING_SECRET` stops the deploy with "required secrets have not been set"; add it as above and retry the build.
- **"That code doesn't match."** The pairing code is the `PAIRING_SECRET` value chosen when deploying. It can't be read back from Cloudflare; set a new one as above if it's lost (that also ends every setup link and cookie).
- **A tool returns a setup link.** A sign-in is missing, for another Moodle site, or no longer accepted. Show the link as given; it works for 2 hours on any device. After signing in, retry the tool.
- **Moodle paste: "That is a web address."** The student copied the page's address. They need the link behind the "open the app" button on that page (press and hold it, Copy Link); it starts with `moodlemobile://` or the university's own app name.
- **Moodle paste: "That link answers a different sign-in."** The link came from an older or a different sign-in attempt. Start again from the button on the setup page and paste the new link.
- **"That sign-in timed out."** A started Moodle sign-in lasts 20 minutes (a Union one 15). Start again.
- **Union paste doesn't sign in.** The pasted address must be the union page the browser landed on after the university sign-in, with `#code=` at the end, and must be pasted within 15 minutes. "No sign-in code" almost always means the student tapped the union's own Log in button after landing (or reloaded): start again and copy the address as soon as the union page appears. If the union's sign-in never comes back to an address with `code=`, it uses a form-post sign-in that only the computer route can handle (see [how-it-works.md](how-it-works.md#students-union-account)).
- **Recordings: "aren't connected".** Connecting recordings is a separate, optional step on the setup page (Lecture recordings). If Panopto ended the connection (the API client was deleted, or the sign-in was revoked), connect again from the same page.
- **Recordings: no "API Clients" in Panopto's User Settings.** The university doesn't let students create API clients, so recordings need Unicosm running on a computer (the helper).
- **Recordings: "Panopto refused the sign-in" or "didn't give a refresh token".** Check the API client's type is "Server-side Web Application" and its redirect URL is exactly the one the setup page shows, then start again. This route is new, so if it still fails, collect the error text for an issue.
- **Recordings: "need Unicosm running on a computer".** The university's profile has no `panoptoUrl` for the Worker; a computer helper can still answer recordings.
- **`document_search` finds nothing.** In the Worker it searches only files and transcripts read there (`document_cache_status` shows how many). **Forget all sign-ins** also empties it.
- **Timetable: "No timetable calendar link is set up yet".** Add the link on `/setup/timetable`; Moodle deadlines work without it.
- **A file or record is stopped by a bot check.** Some sites challenge requests from Cloudflare's addresses. The error includes the address so the student can open it directly.
- **Changing university.** Choose it again on the setup page and sign in to that Moodle; the old Moodle sign-in no longer applies.

## "A newer Unicosm is available" (in an answer, or `update` in `connector_status`)

Unicosm never updates itself; this notice is how the student hears about a release. Pass it on once with the steps it gives. If it says it is a security update (`securityUpdate: true`), recommend updating today; otherwise there is no hurry.

- **Computer:** `npx -y unicosm-mcp@latest setup` (or `npm install -g unicosm-mcp@latest`), then restart the assistant or the helper. A relay deployed with `setup relay` is brought up to date by running `npx -y unicosm-mcp@latest setup relay`.
- **Worker made by the Deploy button:** see [Cloudflare only](#cloudflare-only-no-computer) below.
- To stop the check, set `UNICOSM_UPDATE_CHECK=off` in `settings.env`, or as a Worker variable (in the copy's `wrangler.jsonc` `vars`, or as a secret in the Cloudflare dashboard: a plain-text dashboard variable is removed by the next deploy).

## Still stuck

Collect the `status` output and the exact error text, with any tokens, links and personal details removed, and suggest opening an issue at https://github.com/Playwhiteshark/unicosm/issues.
