# Set up Unicosm for the student

You do the setup; the student only signs in. Work out everything you can from the computer and from the student's university, ask only what you can't find out, then run it. Don't hand the student a terminal of questions.

## Where will it run?

- **You have the tools `setup_check`, `setup_save` and `setup_sign_in`** (Claude Desktop with the Unicosm extension): use them and skip the commands below. Call `setup_check`, ask only what it can't tell you, then do each step in `left`.
- **You can run commands on the student's computer** (Claude Code, Codex, Cursor, Claude Desktop with a terminal tool...): follow steps 0-4 and 7 below. No account is needed and nothing runs anywhere else. Everything works, including lecture recordings and the document cache. Step 6 (a free Cloudflare account) is only for also using it from claude.ai, ChatGPT or a phone.
- **You are Claude Desktop without those tools and can't run commands:** the student downloads https://github.com/Playwhiteshark/unicosm/releases/latest/download/unicosm.mcpb, double-clicks it, clicks Install, and asks again in a new chat. No terminal and no Node.js needed.
- **You can't run commands there** (claude.ai, ChatGPT, a phone app): the student uses [Phone only: Cloudflare](#phone-only-cloudflare), which needs no computer at all. If they have a computer and prefer it, there is also the guided version, one command in a terminal: `npx -y unicosm-mcp setup`.

They can start with the phone route and add a computer later.

## 0. Before you start

- **The package.** Unicosm is on npm as `unicosm-mcp`, so `npx -y unicosm-mcp <command>` needs no install. To work from a clone instead (`git clone https://github.com/Playwhiteshark/unicosm`, `npm ci`, `npm run build`), use `node dist/cli.js <command>` wherever this guide says `npx -y unicosm-mcp <command>`.
- **Node.js 22 or newer.** Check with `node --version`. If it is missing or older, point the student to https://nodejs.org (the LTS installer) or their package manager. Don't install system software without asking.
- **The first `npx` run downloads Unicosm** (document readers and OCR included, so it takes a minute or two and prints nothing meanwhile). Tell the student, and give that first command a few minutes before deciding it hangs.

## 1. Find out what's there: `setup --plan`

```sh
npx -y unicosm-mcp setup --plan
```

It prints JSON and changes nothing:

- `universities`: the built-in and saved university profiles, each with its Moodle address and the modules it can offer (`about` says what each does, `onByDefault` what setup would pick);
- `browser`: Chromium-family browsers found (Edge, Chrome, Brave, Chromium) and whether a private Chromium was downloaded. **Every sign-in opens a browser window**, so `usable: false` means it needs one first (Safari and Firefox can't be used);
- `uv`: needed only for library search on Primo catalogues;
- `assistants`: Claude Desktop, Claude Code, Codex and Cursor, whether each is installed, and whether Unicosm is already in it;
- `signins` and `configured`: what is already done, if setup ran before.

## 2. Ask only what's left

Usually that's just **which university**. Work it out first: from what the student already said, their email domain, or the Moodle address in their browser. Then confirm in one short question, together with anything else you couldn't settle:

- **University not in the list:** you need their Moodle address (the address bar on their Moodle home page). `--apply --moodle-url` checks it before saving. For reading lists, library, the timetable site or other systems there, see [add-a-university.md](add-a-university.md) after setup.
- **Modules:** leave the profile's defaults unless the student asked for something else. Recordings need an extra sign-in; skip them if the student doesn't watch recorded lectures.
- **Web or phone too?** Only if they asked. Otherwise `local`.
- **No browser:** say a private Chromium (about 280 MB, no shortcut, not made default) will be downloaded for sign-ins, or that they can install Chrome or Edge instead.

Don't ask about things the plan already answered, and don't ask one question at a time.

## 3. Apply it: `setup --apply`

```sh
npx -y unicosm-mcp setup --apply --university <id>
```

Options: `--moodle-url https://... [--name "University name"] [--time-zone Europe/Berlin]` in place of `--university` for a university that isn't listed; `--modules default|all|none|recordings,timetable,...`; `--mode local|helper`; `--assistants installed|none|claude-desktop,claude-code,codex,cursor` (default: every one installed; each config is backed up first); `--browser auto|edge|chrome|brave|chromium|<path>`; `--download-browser` (only downloads when no browser is usable). It prints JSON with what it saved, which assistants it connected, and `next`: the sign-ins still to do, each with its command and what the student will see.

If the student installed the Unicosm Claude Code plugin, Claude Code already has the server: leave `claude-code` out of `--assistants`.

## 4. Sign-ins

Run each command from `next` yourself, one at a time, and tell the student first what's about to open. They are long-running and wait for the student, so give each time to finish (run it in the background if your tool times out). The student signs in on the university's own page, including any multi-factor prompt; Unicosm keeps only what the site gives back (a Moodle app token, or a browser session) in the settings folder, and the password stays between the student and the university.

- `signin moodle`: opens the university's Moodle login in a browser window; it closes by itself once signed in (up to 5 minutes). This is the core sign-in. `--status` checks it; `--forget` deletes it; `--paste` reads an app link from stdin instead (for universities with their own branded Moodle app; see [how-it-works.md](how-it-works.md#moodle)).
- `signin recordings`: opens Moodle in Unicosm's own browser profile for Panopto recordings; the student signs in, then closes the window.
- `signin union`: Students' Union UCL (choose "Log in with UCL").
- `signin timetable --page`: opens a page on this computer where the student pastes their timetable's calendar link and taps Save (or Skip). The link never goes through the chat. At UCL it is on the personal timetable, Sync Calendar, Copy URL; a calendar they already subscribe to works too (Google Calendar's "Secret address in iCal format"). It prints `{"timetable":"saved"|"skipped"|"timeout"}` when done. Moodle deadlines need no link. `--name <name>` adds another calendar (up to 5); `--list`, `--remove <name>` and `--forget` manage them.

If a sign-in says no browser was found, run `setup --download-browser` and try again.

### The guided version, for a person at a terminal

`npx -y unicosm-mcp setup` asks the same things one at a time (university, modules, browser, web or phone, sign-ins, assistants) and runs the sign-ins as it goes. Use it when the student is setting up themselves, or when you can't run commands. `--yes` takes every default, `--no-signin` skips sign-ins, `--no-assistants` skips connecting assistants.

## 5. Connecting an assistant by hand

`setup --apply` does this. By hand, the server command is:

```sh
npx -y unicosm-mcp serve
```

- **Claude Code:** install the plugin (`/plugin marketplace add Playwhiteshark/unicosm`, then `/plugin install unicosm@unicosm`), or `claude mcp add --scope user unicosm -- npx -y unicosm-mcp serve`.
- **Claude Desktop:** install the extension, [`unicosm.mcpb`](https://github.com/Playwhiteshark/unicosm/releases/latest/download/unicosm.mcpb) (double-click it), or add to `claude_desktop_config.json` (one or the other, or every tool shows twice):
  ```json
  { "mcpServers": { "unicosm": { "command": "npx", "args": ["-y", "unicosm-mcp", "serve"] } } }
  ```
  On a Mac the extension and the command line share one settings folder. On Windows, Claude keeps a private copy of what the extension saves, so a sign-in done in the extension may not show in the command line, and uninstalling Claude deletes it. On a Mac, an app started from the Dock doesn't see Homebrew's or nvm's folders, so bare `npx` fails with `spawn npx ENOENT`: use npx's full path (`which npx`) as `command`, and add `"env": { "PATH": "<the folder npx is in>:/usr/bin:/bin" }`. `setup --apply` writes it that way.
- **Codex:** `codex mcp add unicosm -- npx -y unicosm-mcp serve`, or in `~/.codex/config.toml`:
  ```toml
  [mcp_servers.unicosm]
  command = "npx"
  args = ["-y", "unicosm-mcp", "serve"]
  ```
- **Cursor:** add the same `mcpServers` entry to `~/.cursor/mcp.json`.

Restart the assistant afterwards. The first start can take a while because `npx` downloads the package; if the first connection fails, retry once it has finished.

## 6. Web and phone assistants: the relay

Web and phone assistants (claude.ai, ChatGPT, the mobile apps) can't start a program on the student's computer, so they need an internet address. That is the relay: a small Cloudflare Worker in the repository's `relay-worker/` folder, deployed to the student's own free Cloudflare account. It stores no university passwords or files.

1. The relay code ships with Unicosm (the npm package and a clone both have it). A relay deployed this way can also answer every tool on its own when the computer is off, once it is set up on its `/setup` page (see the phone route below); whatever it has nothing for goes to the helper.
2. Run `npx -y unicosm-mcp setup relay` (or `node dist/cli.js setup relay` in a clone) in a visible terminal. It signs Wrangler in to Cloudflare in a browser window (the student does this), creates the relay's storage, generates three random secrets and deploys.
3. At the end it prints the relay address and a **pairing code**. The student adds a custom connector with the address `https://<their-relay>/mcp` (claude.ai: Settings > Connectors; ChatGPT: Plugins, then Add, then Add custom MCP server, with OAuth, then Create as a plugin), and types the pairing code when the relay's approval page asks. The pairing code proves the new assistant belongs to them.
4. Keep `unicosm helper` running on the computer (setup can start it at login), or set up an always-on machine (see the repository's `docs/RUN-MODES.md`, "Your own always-on machine": another computer or a Linux box is supported; a Raspberry Pi or an Android phone is untested). Only one helper can be connected to a relay at a time.

Secrets: setup shows the pairing code once so the student can use it. Don't copy the pairing code, the relay device token, the Moodle token or the contents of `settings.env` into chat or into files. If the student needs the pairing code again, tell them where it is (`UCL_RELAY_PAIRING_SECRET` in `settings.env` in the settings folder) rather than printing it.

## 7. Check it works

Each connected assistant has to be quit fully and opened again to load Unicosm. Then call `connector_status` and `courses` (in this session too, if you are one of the connected assistants and your tools have reloaded). If courses come back, Moodle works. `npx -y unicosm-mcp status` shows the same from the computer. For problems, see [troubleshooting.md](troubleshooting.md).

Then tell the student about updates (next section).

## Updates

Unicosm never updates itself, on a computer or on Cloudflare. Before you finish setting up, tell the student, in a sentence or two:

- that it stays on the version they installed until they update it, and releases can include security fixes;
- how they will hear about a new version: their assistant mentions it after an answer, and says clearly if it is a security update. On the phone route, the Worker's `/setup` page also shows it under **Updates**;
- how to update:
  - **on a computer:** `npx -y unicosm-mcp@latest setup` (or `npm install -g unicosm-mcp@latest` if they installed it globally), then restart the assistant. If they set up a relay with `setup relay`, running `npx -y unicosm-mcp@latest setup relay` afterwards brings the relay up to date too;
  - **the Claude Desktop extension:** download `unicosm.mcpb` again and install it over the old one; settings and sign-ins stay;
  - **on the phone route:** on GitHub (the app or the website), open their copy of Unicosm, then **Actions**, then **Update Unicosm**, then **Run workflow**. Cloudflare redeploys it in a minute or two, and their sign-ins stay. Tapping the Deploy button again would make a second, empty Worker instead.

The check is one or two small requests to GitHub that send nothing about the student; `UNICOSM_UPDATE_CHECK=off` turns it off (in `settings.env`, or as a Worker variable).

## Phone only: Cloudflare

Unicosm runs as a Worker in the student's own Cloudflare account. The student's sign-ins stay in that Worker; nothing goes to anyone else's server. It is set up for Cloudflare's **free plan** (Workers Free: no card needed).

What the student needs: a phone or any browser, a free Cloudflare account, and a GitHub account (Cloudflare copies Unicosm into it, and redeploys when they update that copy with its Update Unicosm workflow).

1. **Deploy.** Open https://deploy.workers.cloudflare.com/?url=https://github.com/Playwhiteshark/unicosm and follow Cloudflare's steps: sign in or create the Cloudflare account, connect GitHub, keep the suggested names, and fill in **PAIRING_SECRET**: a private code of at least 8 characters (four random words work well). Then "Create and deploy". The first build takes a few minutes. The Worker's address is shown at the end, like `https://unicosm.<their-subdomain>.workers.dev`.
2. **Set up.** Open `https://<their-worker>/setup`, type the pairing code, and:
   - **Sign in to everything** (shown when there's more than one sign-in): runs the Moodle sign-in, then the union one, then the timetable link, moving to the next as soon as one finishes. The single sign-ins below are also on the page, for signing in to one again later.
   - **University:** pick it from the list (UCL, EU Business School) or choose "Another university (any Moodle)" and give the Moodle address. The page checks the address with Moodle's public settings and says if the Moodle app is switched off there.
   - **Moodle:** tap "Open Moodle sign-in", sign in as usual, then copy the link on the page Moodle ends on ("open the app" or similar: press and hold, Copy Link), come back and tap **Paste and finish**, which reads what they copied and submits it. If the browser won't let the page read the clipboard, they paste into the box by hand and tap Finish. Where Moodle signs in with its own username/password form (no university or Microsoft page), the setup page also offers that form.
   - **Students' Union** (when the profile has one): tap the sign-in button, sign in on the university page, and when the browser lands back on the union's site, copy that page's full address (it ends with a long `#code=…`), come back and tap **Paste and finish**. The union page still shows them as signed out; that's expected, because the sign-in belongs to the Worker, which finishes it with the pasted address. They shouldn't tap the union site's own Log in button first: that starts a different sign-in and replaces the address.
   - **Timetable:** tap "Open the timetable", copy the calendar link (it may start with `webcal://` or `https://`), come back and tap **Paste and finish**. If the timetable is already in Google Calendar or Outlook, the same link works, or Google Calendar's "Secret address in iCal format" for that calendar. More calendars (up to 5) can be added and removed on the same page. Moodle deadlines need no link. "Skip for now" is fine.
   - **Lecture recordings** (optional, not part of "Sign in to everything"): the page walks through creating a Panopto API client: in Panopto, their name, then User Settings, then API Clients, then Create a new API Client; name Unicosm, type **Server-side Web Application**, and the CORS origin and redirect URL the page shows (copy buttons). Then they paste the Client ID and Client Secret, tap **Continue to Panopto**, sign in on Panopto's page and allow access; Panopto sends them back. If there is no API Clients page in Panopto, the university has switched it off and recordings need a computer. This route was tested at UCL in December 2026; if it fails elsewhere, collect the error text.
3. **Connect the assistant.** Add a custom connector with the address `https://<their-worker>/mcp` (claude.ai: Settings > Connectors; ChatGPT: Plugins, then Add, then Add custom MCP server, with OAuth, then Create as a plugin) and type the pairing code when the Worker's approval page asks.
4. **Check.** Ask the assistant to call `connector_status`, then `courses`.
5. **Updates.** Tell the student how updates work on this route ([Updates](#updates)): the Worker doesn't update itself, `/setup` and the assistant say when a new version is out, and **Actions**, then **Update Unicosm**, then **Run workflow** in their GitHub copy updates it.

**Keeping it working.** Once a day the Worker checks the Moodle sign-in, visits the Union so its session stays in use, and refreshes the Panopto connection. Moodle sign-ins usually last about 12 weeks (each university sets this); a Union session lasts until the union or university ends it. When one stops working, the next tool call returns a private setup link that works for 2 hours; the student opens it on any device and signs in again. The setup page also shows each sign-in's state and has **Forget all sign-ins**, which also deletes the timetable links and the text of files read in the Worker.

**Adding a computer later.** `unicosm setup relay` on a computer deploys its own relay and helper. When both are set up, the computer answers first and the Worker takes over when the computer is off or its sign-in has lapsed; `connector_status` then shows both.

**A university not in the list.** "Another university (any Moodle)" covers Moodle. For recordings without a computer, timetable help text, reading lists, library, study spaces or the Union at another university, write a profile ([add-a-university.md](add-a-university.md)) and either add it to `profiles/` in the student's GitHub copy (and to `BUNDLED_PROFILES` in `relay-worker/src/builtin/profiles.ts`), or paste it as the Worker variable `UNICOSM_PROFILE_JSON` in the Cloudflare dashboard (Worker > Settings > Variables and Secrets).
