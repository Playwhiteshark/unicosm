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

- Run `unicosm helper` on a home server, a Raspberry Pi 4 or 5, or a rented Linux box.
- You can use `Dockerfile.hosted`, which includes Chromium and Xvfb.
- Give it the same `UCL_RELAY_*` settings as your computer, and copy your settings folder (sign-ins included) to it, for example as the `/data` volume.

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

Once a university is chosen on `/setup`, the Worker answers the public tools itself, and the other tools when it has what they need. When it doesn't (no working Moodle or Union sign-in, recordings not connected, nothing read in the Worker yet for `document_search`, neither a calendar link nor Moodle for the timetable) and a computer helper is connected to the same Worker, the call goes to the helper; with no helper, the Worker answers with what is missing and a setup link. Without a university chosen, every call goes to the helper as in mode 2.

`moodle_read_resource` downloads the selected file (up to 25 MB) and converts it with Workers AI `toMarkdown`; text and HTML files are used directly. The result is capped at 150,000 characters. Its text, and the text of recording transcripts, is kept in the student's `StudentVault` for `document_search` (at most 300 documents and 40 million characters, oldest dropped first; [`SECURITY.md`](../SECURITY.md#worker-document-cache)).

**Lecture recordings.** The Worker reads Panopto through Panopto's own API, with an API client the student creates for their own account once. `/setup/recordings` walks them through it:

1. In Panopto: their name, then User Settings, then API Clients, then Create a new API Client.
2. Client type **Server-side Web Application**; CORS origin `https://<your-worker>`; redirect URL `https://<your-worker>/setup/recordings/callback` (the page shows both with copy buttons).
3. Paste the Client ID and Client Secret on the page, then sign in on Panopto's own page and allow access. Panopto sends the browser back to the Worker.

A course's recordings are found by searching Panopto folders for the Moodle course code or name. This needs `panoptoUrl` in the profile (UCL's is set), and it works only if the university lets students create API clients; at UCL it was tested in December 2026. If Panopto shows no API Clients page, recordings need the computer helper. To cut access, delete the API client in Panopto, or tap **Disconnect** under Lecture recordings on `/setup` (or **Forget all sign-ins**).

**Timetable.** The student pastes their timetable's calendar (iCal) link on `/setup/timetable`; up to 5 calendars, each removable there. Moodle deadlines are included whenever Moodle is signed in. The link is a secret ([`SECURITY.md`](../SECURITY.md#timetable-calendar-links)).

**Renewal.** A daily cron trigger (`23 5 * * *`, 05:23 UTC) checks that Moodle still accepts the token, visits the Students' Union once to keep its session in use, and refreshes the Panopto token. When a sign-in stops working, the next tool call returns a private setup link that works for 2 hours.

**Per-call limits.** To stay inside Workers Free, the Worker reads at most 10 quizzes per `moodle_quiz_results` call, 4 room groups per `study_spaces` call and 6 pages of a Panopto folder per `moodle_recordings` call; each answer says what it left out, so the assistant can ask again. Unicosm on a computer has none of these caps.

**Cost.** The Worker is configured for the Workers Free plan (at the time of writing: 10 ms CPU per request, 50 subrequests per request, 100,000 requests a day), and `toMarkdown` is free for documents on that plan.

### Updating a Worker deployed with the button

The Deploy button clones this repository into a **new repository** in the student's GitHub account (a copy, not a fork) and connects it to Workers Builds, which rebuilds and redeploys the Worker on every push to that repository's production branch. It may also write the Worker's own name and resource names into that copy's `wrangler.jsonc`.

What follows from that:

- Nothing brings new Unicosm versions into the copy. The Worker stays on the version it was deployed with, including any security fix released later, until its owner updates the copy.
- GitHub's "Sync fork" isn't offered, because the copy isn't a fork.
- Tapping the Deploy button again creates a second Worker with its own empty storage; it doesn't update the first one.
- Updating the copy doesn't touch the student's sign-ins: they live in the Worker's `StudentVault` Durable Object, which keeps its data across deployments of the same Worker.

To hear about new versions, watch this repository's releases on GitHub (Watch, then Custom, then Releases).

Updating today needs git on a computer. Bring a release's files into the copy while keeping the copy's own `wrangler.jsonc`, then push; Workers Builds deploys the result:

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

Files that a release deletes stay in the copy until removed by hand. These steps have not yet been tried on a copy made by the button.

A relay deployed by `unicosm setup relay` uses [`relay-worker/wrangler.jsonc`](../relay-worker/wrangler.jsonc), which has the same bindings, so it has the same `/setup` pages.
