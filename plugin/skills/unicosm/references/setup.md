# Set up Unicosm for the student

Work through these steps with the student. Explain what each step does before you run it.

## Where will it run?

- **The student uses an assistant on their own computer** (Claude Desktop, Claude Code, Codex, Cursor...): follow steps 0-3 and 5 below. No account is needed and nothing runs anywhere else. Everything works, including lecture recordings and the document cache. Step 4 (a free Cloudflare account) is only for also using it from claude.ai, ChatGPT or a phone.
- **The student only has a phone** (or doesn't want to install anything): follow [Phone only: Cloudflare](#phone-only-cloudflare) at the end. Every tool works there. Lecture recordings need a one-time Panopto API client, which only some universities allow; the document cache covers files read in the Worker.

They can start with the phone route and add a computer later.

## 0. Before you start

- **The package.** Unicosm is on npm as `unicosm-mcp`, so `npx -y unicosm-mcp <command>` needs no install. To work from a clone instead (`git clone https://github.com/Playwhiteshark/unicosm`, `npm ci`, `npm run build`), use `node dist/cli.js <command>` wherever this guide says `npx -y unicosm-mcp <command>`.
- **Node.js 22 or newer.** Check with `node --version`. If it is missing or older, point the student to https://nodejs.org (the LTS installer) or their package manager. Don't install system software without asking.
- **Optional extras.** A Chromium-family browser (Edge, Chrome, Brave or Chromium) is needed only for lecture recordings and the Students' Union. `uv` (https://docs.astral.sh/uv/) is needed only for library search on Primo catalogues (not Syracuse). Setup checks both and says what is missing.

## 1. Run the guided setup

```sh
npx -y unicosm-mcp setup
```

Setup is interactive: it asks one question at a time. Run it in a terminal the student can see and type into (for example, open a terminal tab for them). Don't pipe answers into it. If you can only run commands without a visible terminal, explain each question below and let the student run it themselves.

What it asks, in order:

1. **University.** A list of university profiles (UCL is built in, plus any the student has in `<settings folder>/profiles/`) and "Somewhere else (any Moodle)". "Somewhere else" asks for the university's name, its **Moodle address** (for example `https://moodle.example.ac.uk`, from the browser's address bar on their Moodle) and the **time zone** for dates, then saves a profile with Moodle and recordings. To add reading lists, library or other systems for that university afterwards, follow [add-a-university.md](add-a-university.md).
2. **Modules to include.** Moodle is always on. Setup offers only the optional modules the chosen profile has addresses for (recordings is always offered), each as a yes/no question: recordings, Students' Union (offered when the profile has a `unionUrl`; built for UCL's union), reading lists, library, Discovery, timetable (always offered) and study spaces (offered when the profile has `studySpaces`).
3. **Browser.** Only asked if recordings or the Union are on. Unicosm drives a browser the student already has, hidden and with its own separate profile, so their normal browser, tabs and logins are never touched. If none is found it offers a private Chromium download (about 150 MB).
4. **How they'll use it.** "Just this computer" (assistants installed here) or "web and phone" (relay + helper, on this computer or on another machine that stays on). Start with "just this computer" unless they asked for web or phone. For always-on use without a machine, the Cloudflare-only Worker (below) is simpler.
5. **Sign-ins.** See step 2 below.
6. **Connecting assistants on this computer.** Setup offers to add Unicosm to Claude Desktop, Claude Code, Codex and Cursor, editing each config only after a yes and keeping a backup. It also prints snippets for any other assistant.
7. **Relay** (only for the web and phone choice). See step 4 below.
8. **Check.** Runs `unicosm status`.

Flags: `--yes` takes every default without questions (non-interactive, skips sign-ins), `--no-signin` skips the sign-in step, `--no-assistants` skips step 6. Run setup again any time to change an answer.

If the student installed the Unicosm Claude Code plugin, Claude Code already has the server; answer **no** when setup offers to add it to Claude Code, or pass `--no-assistants` if no other assistant needs it, so it isn't added twice.

## 2. Sign-ins

Each sign-in opens one visible browser window at the university's normal login page. The student signs in there as usual, including any multi-factor prompt, and the window closes on its own. Unicosm keeps only what the site gives back (a Moodle app token, or a browser session) in the settings folder; the password stays between the student and the university.

- `npx -y unicosm-mcp signin moodle` gets a Moodle mobile-app token. This is the core sign-in. `--status` checks it; `--forget` deletes it; `--paste` reads an app link or token from the terminal instead of opening a window (for universities with their own branded Moodle app; see [how-it-works.md](how-it-works.md#moodle)).
- `npx -y unicosm-mcp signin recordings` signs the hidden browser in to Moodle for Panopto recordings.
- `npx -y unicosm-mcp signin union` signs in to Students' Union UCL (choose "Log in with UCL").
- `npx -y unicosm-mcp signin timetable` adds the timetable's calendar link. No browser opens: the student copies the link from their university's timetable (at UCL: personal timetable, then Sync Calendar, then Copy URL) or from a calendar they already subscribe to it in (Google Calendar's "Secret address in iCal format" works for any calendar), and pastes it into the terminal, not into chat. `--name <name>` adds another calendar (up to 5), `--list` shows them by host only, `--remove <name>` and `--forget` delete them. Moodle deadlines come with the Moodle sign-in and need nothing here.

These are long-running commands that wait for the student. Start them in a visible terminal and tell the student a browser window is about to open.

## 3. Connect assistants on this computer

The usual route is setup's step 6. By hand, the server command is:

```sh
npx -y unicosm-mcp serve
```

- **Claude Code:** install the plugin (`/plugin marketplace add Playwhiteshark/unicosm`, then `/plugin install unicosm@unicosm`), or `claude mcp add --scope user unicosm -- npx -y unicosm-mcp serve`.
- **Claude Desktop:** install the `unicosm.mcpb` extension if one is offered on the releases page, or add to `claude_desktop_config.json`:
  ```json
  { "mcpServers": { "unicosm": { "command": "npx", "args": ["-y", "unicosm-mcp", "serve"] } } }
  ```
  The extension still needs `npx -y unicosm-mcp setup` once for the sign-ins.
- **Codex:** `codex mcp add unicosm -- npx -y unicosm-mcp serve`, or in `~/.codex/config.toml`:
  ```toml
  [mcp_servers.unicosm]
  command = "npx"
  args = ["-y", "unicosm-mcp", "serve"]
  ```
- **Cursor:** add the same `mcpServers` entry to `~/.cursor/mcp.json`.

Restart the assistant afterwards. The first start can take a while because `npx` downloads the package; if the first connection fails, retry once it has finished.

## 4. Web and phone assistants: the relay

Web and phone assistants (claude.ai, ChatGPT, the mobile apps) can't start a program on the student's computer, so they need an internet address. That is the relay: a small Cloudflare Worker in the repository's `relay-worker/` folder, deployed to the student's own free Cloudflare account. It stores no university passwords or files.

1. The relay code ships with Unicosm (the npm package and a clone both have it). A relay deployed this way can also answer every tool on its own when the computer is off, once it is set up on its `/setup` page (see the phone route below); whatever it has nothing for goes to the helper.
2. Run `npx -y unicosm-mcp setup relay` (or `node dist/cli.js setup relay` in a clone) in a visible terminal. It signs Wrangler in to Cloudflare in a browser window (the student does this), creates the relay's storage, generates three random secrets and deploys.
3. At the end it prints the relay address and a **pairing code**. The student adds a custom connector with the address `https://<their-relay>/mcp` (claude.ai: Settings > Connectors; ChatGPT: Plugins, then Add, then Add custom MCP server, with OAuth, then Create as a plugin), and types the pairing code when the relay's approval page asks. The pairing code proves the new assistant belongs to them.
4. Keep `unicosm helper` running on the computer (setup can start it at login), or set up an always-on machine (see the repository's `docs/RUN-MODES.md`, "Your own always-on machine": another computer or a Linux box is supported; a Raspberry Pi or an Android phone is untested). Only one helper can be connected to a relay at a time.

Secrets: setup shows the pairing code once so the student can use it. Don't copy the pairing code, the relay device token, the Moodle token or the contents of `settings.env` into chat or into files. If the student needs the pairing code again, tell them where it is (`UCL_RELAY_PAIRING_SECRET` in `settings.env` in the settings folder) rather than printing it.

## 5. Check it works

Run `npx -y unicosm-mcp status`, then ask the assistant to call `connector_status` and `moodle_courses`. If courses come back, Moodle works. For problems, see [troubleshooting.md](troubleshooting.md).

Then tell the student about updates (next section).

## Updates

Unicosm never updates itself, on a computer or on Cloudflare. Before you finish setting up, tell the student, in a sentence or two:

- that it stays on the version they installed until they update it, and releases can include security fixes;
- how they will hear about a new version: `connector_status` then has an `update` field, and their assistant is told to mention it once. On the phone route, the Worker's `/setup` page also shows it under **Updates**;
- how to update:
  - **on a computer:** `npx -y unicosm-mcp@latest setup` (or `npm install -g unicosm-mcp@latest` if they installed it globally), then restart the assistant. If they set up a relay with `setup relay`, running `npx -y unicosm-mcp@latest setup relay` afterwards brings the relay up to date too;
  - **on the phone route:** on GitHub (the app or the website), open their copy of Unicosm, then **Actions**, then **Update Unicosm**, then **Run workflow**. Cloudflare redeploys it in a minute or two, and their sign-ins stay. Tapping the Deploy button again would make a second, empty Worker instead.

The check is one request to GitHub that sends nothing about the student; `UNICOSM_UPDATE_CHECK=off` turns it off (in `settings.env`, or as a Worker variable).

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
4. **Check.** Ask the assistant to call `connector_status`, then `moodle_courses`.
5. **Updates.** Tell the student how updates work on this route ([Updates](#updates)): the Worker doesn't update itself, `/setup` and the assistant say when a new version is out, and **Actions**, then **Update Unicosm**, then **Run workflow** in their GitHub copy updates it.

**Keeping it working.** Once a day the Worker checks the Moodle sign-in, visits the Union so its session stays in use, and refreshes the Panopto connection. Moodle sign-ins usually last about 12 weeks (each university sets this); a Union session lasts until the union or university ends it. When one stops working, the next tool call returns a private setup link that works for 2 hours; the student opens it on any device and signs in again. The setup page also shows each sign-in's state and has **Forget all sign-ins**, which also deletes the timetable links and the text of files read in the Worker.

**Adding a computer later.** `unicosm setup relay` on a computer deploys its own relay and helper. When both are set up, the computer answers first and the Worker takes over when the computer is off or its sign-in has lapsed; `connector_status` then shows both.

**A university not in the list.** "Another university (any Moodle)" covers Moodle. For recordings without a computer, timetable help text, reading lists, library, study spaces or the Union at another university, write a profile ([add-a-university.md](add-a-university.md)) and either add it to `profiles/` in the student's GitHub copy (and to `BUNDLED_PROFILES` in `relay-worker/src/builtin/profiles.ts`), or paste it as the Worker variable `UNICOSM_PROFILE_JSON` in the Cloudflare dashboard (Worker > Settings > Variables and Secrets).
