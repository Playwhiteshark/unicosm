# Set up Unicosm for the student

Work through these steps with the student. Explain what each step does before you run it. Everything here runs on the student's own computer.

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
2. **Modules to include.** Moodle is always on. Setup offers only the optional modules the chosen profile has addresses for (recordings is always offered), each as a yes/no question: recordings, Students' Union (offered when the profile has a `unionUrl`; built for UCL's union), reading lists, library, Discovery.
3. **Browser.** Only asked if recordings or the Union are on. Unicosm drives a browser the student already has, hidden and with its own separate profile, so their normal browser, tabs and logins are never touched. If none is found it offers a private Chromium download (about 150 MB).
4. **How they'll use it.** "Just this computer" (assistants installed here), "web and phone while this computer is on" (relay + helper), or "always on" (relay + an always-on machine). Start with "just this computer" unless they asked for web or phone.
5. **Sign-ins.** See step 2 below.
6. **Connecting assistants on this computer.** Setup offers to add Unicosm to Claude Desktop, Claude Code, Codex and Cursor, editing each config only after a yes and keeping a backup. It also prints snippets for any other assistant.
7. **Relay** (only for the web/phone or always-on choices). See step 4 below.
8. **Check.** Runs `unicosm status`.

Flags: `--yes` takes every default without questions (non-interactive, skips sign-ins), `--no-signin` skips the sign-in step, `--no-assistants` skips step 6. Run setup again any time to change an answer.

If the student installed the Unicosm Claude Code plugin, Claude Code already has the server; answer **no** when setup offers to add it to Claude Code, or pass `--no-assistants` if no other assistant needs it, so it isn't added twice.

## 2. Sign-ins

Each sign-in opens one visible browser window at the university's normal login page. The student signs in themselves, as usual, including any multi-factor prompt. The window closes on its own.

- **Never ask for the student's username or password, never type into the sign-in window for them, and never read the window's contents.** Unicosm doesn't store passwords. It keeps only what the site gives back (a Moodle app token, or a browser session) in the settings folder.
- `npx -y unicosm-mcp signin moodle` gets a Moodle mobile-app token. This is the core sign-in. `--status` checks it; `--forget` deletes it.
- `npx -y unicosm-mcp signin recordings` signs the hidden browser in to Moodle for Panopto recordings.
- `npx -y unicosm-mcp signin union` signs in to Students' Union UCL (choose "Log in with UCL").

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

1. The relay code ships with Unicosm (the npm package and a clone both have it).
2. Run `npx -y unicosm-mcp setup relay` (or `node dist/cli.js setup relay` in a clone) in a visible terminal. It signs Wrangler in to Cloudflare in a browser window (the student does this), creates the relay's storage, generates three random secrets and deploys.
3. At the end it prints the relay address and a **pairing code**. The student adds a custom connector with the address `https://<their-relay>/mcp` (claude.ai: Settings > Connectors; ChatGPT: Settings > Apps), and types the pairing code when the relay's approval page asks. The pairing code proves the new assistant belongs to them.
4. Keep `unicosm helper` running on the computer (setup can start it at login), or set up an always-on machine (see the repository's `docs/RUN-MODES.md`).

Secrets: setup shows the pairing code once so the student can use it. Don't copy the pairing code, the relay device token, the Moodle token or the contents of `settings.env` into chat or into files. If the student needs the pairing code again, tell them where it is (`UCL_RELAY_PAIRING_SECRET` in `settings.env` in the settings folder) rather than printing it.

## 5. Check it works

Run `npx -y unicosm-mcp status`, then ask the assistant to call `connector_status` and `moodle_courses`. If courses come back, Moodle works. For problems, see [troubleshooting.md](troubleshooting.md).
