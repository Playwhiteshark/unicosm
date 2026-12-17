# Ways to run it

There are three ways to run the connector program, and each one adds to the one before. The code for each is in [`src/modes/`](../src/modes/index.ts), and `unicosm` starts any of them. A fourth way needs no computer at all: the relay Worker answers the tools itself (see [Cloudflare only](#cloudflare-only-no-computer)).

```text
1. Just this computer
   Claude Desktop / Claude Code / Codex / Cursor ──stdio──▶ unicosm serve ──▶ Moodle, Panopto, ...

2. Web and phone, while this computer is on
   claude.ai / ChatGPT / phone apps ──HTTPS──▶ relay (your Cloudflare Worker)
                                                  ▲
                         unicosm helper ──┘ (outbound WebSocket from this computer)
                                  └──▶ the same connector as mode 1

3. Always on
   claude.ai / ChatGPT / phone apps ──HTTPS──▶ relay
        either: unicosm helper on an always-on machine (outbound, like mode 2)
        or:     relay ──HTTPS──▶ unicosm server on an HTTPS host

Cloudflare only (no computer)
   claude.ai / ChatGPT / phone apps ──HTTPS──▶ relay ──▶ Moodle, Panopto, Students' Union, timetable, reading lists, library, repository
```

## 1. Just this computer (`local`)

- **Run:** nothing by hand. Each assistant starts `unicosm serve` when it needs it and talks to it over stdin/stdout (MCP stdio).
- **Set up:** `unicosm setup` writes the assistant configs after asking, or prints snippets. By hand, the command is `node <clone>/dist/cli.js serve`.
- **Needs:** Node.js 22. A Chromium-family browser only for recordings and the Union.

## 2. Web and phone, while this computer is on (`helper`)

Web assistants can't start a program on your computer, so they need an address on the internet. That address is **the relay**, part of this project in [`relay-worker/`](../relay-worker). It runs on Cloudflare Workers (the free plan is enough) and:

- publishes the connector's tools at `https://<your-relay>/mcp`;
- signs assistants in with OAuth. You approve each new assistant once, with a pairing code that only you have;
- passes each tool call to your computer over a WebSocket that your computer opened, so your computer needs no open port;
- stores the OAuth grants it issues. In this mode it holds no university passwords, sign-ins or files (in the [Cloudflare-only](#cloudflare-only-no-computer) way it keeps the sign-ins itself).

**Set up:** `unicosm setup relay`.

1. Wrangler (Cloudflare's tool) signs in to your Cloudflare account in a browser window.
2. Setup creates the relay's storage and writes `<settings folder>/relay/wrangler.jsonc`, your copy of the Worker settings (kept with your settings, so updates don't lose it).
3. Setup makes three random secrets and deploys the Worker.
4. Setup saves the relay address, this device's token and the pairing code to your `settings.env`.

**Run:** `unicosm helper`. Setup can start it when you log in. Windows uses a Task Scheduler task, macOS a LaunchAgent and Linux a systemd user service. The login item runs the same command setup gives assistants, with `helper` in place of `serve` (for example `npx -y unicosm-mcp helper`, or `node <clone>/dist/cli.js helper`).

**Connect an assistant:** add a custom connector with the address `https://<your-relay>/mcp` (on claude.ai under Settings > Connectors, in ChatGPT under Settings > Apps). Enter the pairing code when the relay's approval page asks for it.

## 3. Always on (`server`)

This mode uses the same relay, but the connector runs on a machine that is always on, so assistants still work while your computer is off. The program does not care what that machine is. There are two ways to set it up:

**a. Helper on an always-on machine.** This is the simplest and needs no public address.

- Run `unicosm helper` on a home server, a Raspberry Pi, a rented Linux box or a computer you leave on ([which machines](#your-own-always-on-machine)).
- You can use `Dockerfile.hosted`, which includes Chromium and Xvfb.
- Give it the same `UCL_RELAY_*` settings as your computer, and copy your settings folder (sign-ins included) to it, for example as the `/data` volume.
- Run the helper on one machine at a time. The relay forwards calls only while exactly one helper is connected; with two, calls fail with "Paired device is offline or has an invalid session count". Turn off the helper's login item on your everyday computer when the always-on machine takes over.

**b. HTTPS server.** Run `unicosm server` (`Dockerfile.cloudrun`) on any host that serves HTTPS. It needs:

| Setting | What it is |
|---|---|
| `PORT` | Port to listen on |
| `UCL_RUNTIME_TOKEN` | Shared secret. Set the same value as the relay's `RUNTIME_TOKEN` secret, and the server's URL as `RUNTIME_URL` |
| `UCL_PUBLIC_RELAY_ORIGIN` | Your relay's address, used in sign-in links |
| `UCL_HOSTED_STATE_FILE` *or* `UCL_HOSTED_STATE_BUCKET` | Where sign-in state is kept: a file on a persistent disk, or a Google Cloud Storage bucket |
| `UCL_MOODLE_TOKEN` | The Moodle app token, from your host's secret store |

This setup adds **sign-in links**. When the university asks you to sign in again, a tool error includes a private, short-lived link you can open on your phone.

`unicosm server-push` copies the recordings and Union sign-ins from this computer to the server.

### Worked examples (not requirements)

- [`deploy/cloud-run`](../deploy/cloud-run) and [`docs/CLOUD-RUN.md`](CLOUD-RUN.md): Google Cloud Run (scale-to-zero, within the free tier) with Secret Manager and a Cloud Storage bucket.
- [`deploy/oci`](../deploy/oci) and [`docs/history/OCI-HOSTED-SPIKE.md`](history/OCI-HOSTED-SPIKE.md): an Oracle Cloud VM running the helper container.
- [`deploy/home-egress`](../deploy/home-egress) and [`docs/HOME-EGRESS.md`](HOME-EGRESS.md): any always-on Linux machine at home (a Raspberry Pi works) that lends its internet connection when the university's sign-in blocks cloud addresses. It allows only the university's domains (`UNICOSM_EGRESS_HOSTS`, UCL by default).

Server setup itself (accounts, billing, CLIs and DNS) belongs to whichever host you pick. These examples show one way to do it.

### Your own always-on machine

Most students don't need one: the [Cloudflare-only](#cloudflare-only-no-computer) Worker needs no machine at all and is the recommended route. A machine of your own running `unicosm helper`, connected to your own relay, adds three things:

- no Worker per-call caps (every room group in `study_spaces`, every quiz in `moodle_quiz_results`, every recording in `moodle_recordings`; see the per-call limits under [Cloudflare only](#cloudflare-only-no-computer));
- fuller file reading: files are extracted on that machine (up to 30 MB, with `officeparser`) rather than by Workers AI (25 MB, text capped at 150,000 characters);
- your own network address: university sites see your home connection, not Cloudflare's addresses, which some bot checks treat differently.

The helper needs Node.js 22 and an outbound internet connection. Moodle, the timetable, reading lists, library search (Primo also needs `uv`), the repository and study spaces need nothing else. On a computer, lecture recordings and the Students' Union also need a Chromium-family browser and a display (or Xvfb), which is the heaviest part.

| Machine | Status |
|---|---|
| Another computer or laptop left on (Windows, macOS, Linux) | Supported: this is the normal helper (mode 2), set up with `unicosm setup relay` and started at login. CI builds and tests Unicosm on all three systems. |
| A Linux server or home box | Supported: run `unicosm helper` directly, or the `Dockerfile.hosted` container, which runs the helper under Xvfb with Chromium (see [`deploy/oci`](../deploy/oci) for a worked example). CI builds that image and starts its browser on x86-64 Linux; the image on ARM hasn't been tested. |
| Raspberry Pi 4 or 5, or Pi Zero 2 W, with a 64-bit OS | Not tested. Official Node.js builds exist for 64-bit ARM. The Zero 2 W's 512 MB is tight for a browser, so the browser-based parts (the Students' Union and recordings on a computer) may not fit there. The other parts need no browser. |
| Original Pi Zero or Zero W (32-bit ARMv6) | Not a supported target: there is no official Node.js build for ARMv6, only the experimental unofficial-builds project. |
| An Android phone with Termux | Not tested. Node.js runs there, but there is no browser for Unicosm to drive, so only the parts that need none (Moodle through its app token, the timetable, reading lists, library, repository, study spaces) could work. |

Whatever the machine, it needs the relay settings and the sign-ins from the settings folder, as in way **a** under [3. Always on](#3-always-on-server), and must be the only helper connected to the relay.

## Cloudflare only (no computer)

For students without a computer to run Unicosm on. The relay Worker itself calls Moodle, Panopto, the Students' Union, the student's calendar link, reading lists, the library catalogue, the library's study-space bookings and the repository, so nothing else has to run. Everything is in the student's own Cloudflare account and is set up from a phone. The code is in [`relay-worker/src/builtin/`](../relay-worker/src/builtin).

**Deploy.** The "Deploy to Cloudflare" button in the [README](../README.md#without-a-computer) (`https://deploy.workers.cloudflare.com/?url=https://github.com/Playwhiteshark/unicosm`) needs a GitHub account and a free Cloudflare account. Cloudflare copies this repository to the student's GitHub, creates the KV namespace and Durable Objects in their account, asks for `PAIRING_SECRET` (at least 8 characters; this is the pairing code) and deploys through Workers Builds. It uses the root [`wrangler.jsonc`](../wrangler.jsonc), [`.dev.vars.example`](../.dev.vars.example) and `npm run deploy`. `DEVICE_TOKEN` and `REVIEWER_PAIRING_SECRET` are optional: without them (or with fewer than 8 characters) no computer helper and no reviewer account can connect.

**Set up.** Open `https://<your-worker>/setup` and type the pairing code. The page then:

1. picks the university: a bundled profile (`ucl`, `eu-business-school`) or "another university (any Moodle)" by its address, which the Worker checks with Moodle's public `tool_mobile_get_public_config`;
2. signs in to Moodle;
3. signs in to the Students' Union, where the profile has one (UCL);
4. adds the timetable's calendar link (`/setup/timetable`), where the profile has the timetable module; "Sign in to everything" runs steps 2 to 4 in turn;
5. optionally connects lecture recordings (`/setup/recordings`), where the profile has a `panoptoUrl` (below);
6. shows the address to add to an assistant, `https://<your-worker>/mcp`, approved with the pairing code as in mode 2.

The sign-ins are described in [`AUTH.md`](./AUTH.md#sign-in-on-a-cloudflare-only-worker). A Worker setting can fix the university instead: `UNICOSM_PROFILE_JSON` (a whole profile), `UNICOSM_PROFILE` (a bundled profile) or `MOODLE_URL`, with `TIME_ZONE`.

**What works where.** The Worker answers every tool on the relay:

| Area | Tools |
|---|---|
| Status | `connector_status` |
| Moodle | `moodle_status`, `moodle_courses`, `moodle_course_outline`, `moodle_find_activity`, `moodle_announcements`, `moodle_course_grades`, `moodle_quiz_results`, `moodle_resources`, `moodle_read_resource` |
| Recordings | `moodle_recordings`, `moodle_recording_transcript`, after the Panopto connection below |
| Earlier reads | `document_search`, `document_cache_status`, over files and transcripts read in the Worker |
| Students' Union | `union_status`, `union_account_section` |
| Timetable | `timetable_events`, `timetable_next` |
| Public modules | `reading_list_*`, `library_search` (Primo VE or Syracuse), `library_record`, `library_suggest`, `library_cite` (Primo), `ucl_discovery_record`, `study_spaces` |

Once a university is chosen on `/setup`, the Worker answers every tool itself, with what is missing and a setup link where it isn't signed in. When a computer helper is connected to the same Worker, the computer answers first: it has no per-call limits (every quiz, every study-space group, recordings through the browser). The Worker answers instead when the computer is offline, takes longer than 45 seconds, or its own sign-in has lapsed. `connector_status` and `document_cache_status` then show both sides, and `document_search` searches both caches. Without a university chosen, every call goes to the helper as in mode 2.

`moodle_read_resource` downloads the selected file (up to 25 MB) and converts it with Workers AI `toMarkdown`; text and HTML files are used directly. The result is capped at 150,000 characters. Its text, and the text of recording transcripts, is kept in the student's `StudentVault` for `document_search` (at most 300 documents and 40 million characters, oldest dropped first; [`SECURITY.md`](../SECURITY.md#worker-document-cache)).

**Lecture recordings.** The Worker reads Panopto through Panopto's own API, with an API client the student creates for their own account once. `/setup/recordings` walks them through it:

1. In Panopto: their name, then User Settings, then API Clients, then Create a new API Client.
2. Client type **Server-side Web Application**; CORS origin `https://<your-worker>`; redirect URL `https://<your-worker>/setup/recordings/callback` (the page shows both with copy buttons).
3. Paste the Client ID and Client Secret on the page, then sign in on Panopto's own page and allow access. Panopto sends the browser back to the Worker.

A course's recordings are found by searching Panopto folders for the Moodle course code or name. This needs `panoptoUrl` in the profile (UCL's is set), and it works only if the university lets students create API clients; at UCL it was tested in December 2026. If Panopto shows no API Clients page, recordings need the computer helper. To cut access, delete the API client in Panopto, or tap **Disconnect** under Lecture recordings on `/setup` (or **Forget all sign-ins**).

**Timetable.** The student pastes their timetable's calendar (iCal) link on `/setup/timetable`; up to 5 calendars, each removable there. Moodle deadlines are included whenever Moodle is signed in. The link is a secret ([`SECURITY.md`](../SECURITY.md#timetable-calendar-links)).

**Renewal.** A daily cron trigger (`23 5 * * *`, 05:23 UTC) checks that Moodle still accepts the token, visits the Students' Union once to keep its session in use, and refreshes the Panopto token. When a sign-in stops working, the next tool call returns a private setup link that works for 2 hours.

**Per-call limits.** To stay inside Workers Free (50 outside requests per call), the Worker reads at most 10 quizzes per `moodle_quiz_results` call (pass `quizIds` for the others); 4 room groups per `study_spaces` call, with up to 3 availability pages each (`location: "all"` still stops at 4 and lists the rest under `skipped`); and the newest 150 recordings of a Panopto folder per `moodle_recordings` call (an `olderNotListed` field says when there are more). Each answer says what it left out. Unicosm on a computer, or a helper on an always-on machine, has none of these caps: `study_spaces` checks every room group (4 at a time) and `moodle_quiz_results` reads every quiz. Only its browser fallback for Moodle, used when there is no Moodle app token, still reads at most 10 quizzes per call.

**Cost.** The Worker is configured for the Workers Free plan (at the time of writing: 10 ms CPU per request, 50 subrequests per request, 100,000 requests a day), and `toMarkdown` is free for documents on that plan.

### Updating a Worker deployed with the button

The Deploy button clones this repository into a **new repository** in the student's GitHub account (a copy, not a fork) and connects it to Workers Builds, which rebuilds and redeploys the Worker on every push to that repository's production branch. It may also write the Worker's own name and resource names into that copy's `wrangler.jsonc`.

What follows from that:

- Nothing brings new Unicosm versions into the copy by itself. The Worker stays on the version it was deployed with, including any security fix released later, until its owner updates the copy.
- GitHub's "Sync fork" isn't offered, because the copy isn't a fork.
- Tapping the Deploy button again creates a second Worker with its own empty storage; it doesn't update the first one.
- Updating the copy doesn't touch the student's sign-ins: they live in the Worker's `StudentVault` Durable Object, which keeps its data across deployments of the same Worker.
- This project's own CI workflows don't run in the copy (they check `github.repository`; forks still run them), so pushes to the copy only trigger Workers Builds.

The student hears about a new version from the [update notice](#update-notices): `connector_status` and the **Updates** section of `/setup`. Watching this repository's releases on GitHub (Watch, then Custom, then Releases) works too.

**With the Update Unicosm workflow.** The copy includes [`.github/workflows/update-unicosm.yml`](../.github/workflows/update-unicosm.yml), so there is nothing to set up. On GitHub (the app or the website): open the copy, then **Actions**, then **Update Unicosm**, then **Run workflow**. The optional version field takes a release tag such as `v0.4.0`; left empty, it takes the latest release. The workflow runs only when started by hand, and never in this repository itself. It runs [`scripts/update-from-release.mjs`](../scripts/update-from-release.mjs), which:

1. finds the latest release of this repository (or uses the tag given) and stops if the copy's `package.json` already has that version;
2. fetches that release's tag and brings in all its files;
3. deletes files the release removed since the copy's own version (only when the copy's version is itself a release; otherwise it says none were removed);
4. handles `wrangler.jsonc`: a copy whose file is still exactly its release's takes the new release's file as it is. Otherwise the copy's own deployment settings are kept (`name`, `account_id`, `routes`/`route`, `workers_dev`, `preview_urls`, KV/D1/R2 resource IDs matched by binding name, and its `vars`, with variables new in the release added), and everything else, such as bindings, Durable Object exports and migrations, comes from the release. The merged file is written as plain JSON, so its comments are dropped;
5. leaves `.github/workflows` unchanged (see below).

The workflow then commits ("Update Unicosm to v<version>") and pushes, and Workers Builds deploys the push in a minute or two. The script is tested against local test repositories (`tests/update-from-release.test.ts`).

**When a release changes workflow files.** GitHub doesn't let a workflow's own token change files in `.github/workflows`, so the workflow leaves them as they were and its log says that the release changed them. Bring those files in by hand: open each one in this repository at the release's tag, copy it, and paste it over the copy's file with GitHub's editor (the pencil icon), or use the git route below.

**Copies made before 0.3.0** don't have the workflow or the script yet. Their first update has to use the git route below; after that, the workflow is there.

**With git on a computer.** In a clone of the copy that already has `scripts/update-from-release.mjs`, `node scripts/update-from-release.mjs [v<version>]` does what the workflow does; then bring in any changed workflows (`git checkout v<version> -- .github/workflows`), commit and push. Without the script (copies made before 0.3.0):

```sh
git clone https://github.com/<you>/<your-copy>
cd <your-copy>
git fetch https://github.com/Playwhiteshark/unicosm tag v<version>
git checkout v<version> -- .
git checkout HEAD -- wrangler.jsonc
git diff --stat HEAD v<version> -- wrangler.jsonc   # copy any new bindings or migrations by hand
git commit -m "Update Unicosm to v<version>"
git push
```

Here files that a release deletes stay in the copy until removed by hand, and these steps have not been tried on a copy made by the button.

A relay deployed by `unicosm setup relay` uses [`relay-worker/wrangler.jsonc`](../relay-worker/wrangler.jsonc), which has the same bindings, so it has the same `/setup` pages.

## Updates

Unicosm never updates itself, wherever it runs. It tells the student when a newer release is out, and the student decides when to update.

### Update notices

`connector_status` returns the running `version` and, when a newer GitHub release exists, an `update` field with the steps for that place (a computer or the Worker). Both MCP servers' instructions ask the assistant to pass an update notice on to the student once. A Worker's `/setup` page shows the same under **Updates**. The code is [`src/updates.ts`](../src/updates.ts), shared by the computer and the Worker.

The check is one `HEAD` request to `https://github.com/Playwhiteshark/unicosm/releases/latest`, reading only the release tag from the redirect, so no GitHub API limit applies. The answer is remembered in memory (per process or Worker instance) for 12 hours, or for an hour after a failed check, and any failure means "don't know", never an error. What the request carries is described in [`SECURITY.md`](../SECURITY.md#update-check). `UNICOSM_UPDATE_CHECK=off` turns it off; `connector_status` then reports only the version. On a computer, put it in `settings.env`. On a Worker, add it to `vars` in the Worker's `wrangler.jsonc` (the copy's own file for a button-made Worker, which the updater keeps; `<settings folder>/relay/wrangler.jsonc` for `unicosm setup relay`), or set it in the Cloudflare dashboard (both Wrangler configurations set `keep_vars`, so dashboard variables survive a redeploy).

### Updating on a computer

Run `npx -y unicosm-mcp@latest setup` (or `npm install -g unicosm-mcp@latest` if Unicosm was installed that way), then restart the assistant, or the helper (`unicosm helper`, or its login item). A clone updates with `git pull`, `npm ci` and `npm run build`.

Setup writes assistant settings that start `npx -y unicosm-mcp@<version> serve`, pinned to the version that ran setup, so running a newer setup moves every assistant to the new version. If you added Unicosm to an assistant by hand with an unpinned `npx -y unicosm-mcp serve`, npx can keep starting the copy it downloaded first: use `unicosm-mcp@latest` in that line, or run setup. The Claude Code plugin pins the version of each plugin release.

### Updating a relay deployed by `unicosm setup relay`

The relay's code ships in the npm package, so update the package as above and run `unicosm setup relay` again. It redeploys the same Worker from the new code and keeps its secrets (pairing code and device token) and its settings in `<settings folder>/relay/wrangler.jsonc`, including the `vars` there. A relay made by the Deploy button is updated as [above](#updating-a-worker-deployed-with-the-button).
