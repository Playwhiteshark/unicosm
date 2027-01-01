# Development conventions

## Canonical branch

`main` is the only canonical long-lived branch.

For substantive work:

1. start from current `main`;
2. create a short-lived `feature/<name>` or `fix/<name>` branch;
3. keep the change scoped;
4. require CI typecheck/tests/build to pass;
5. merge it back into `main` when complete;
6. delete the short-lived branch when no unique work remains.

Do not maintain parallel release branches, alternate `main` branches or permanent feature branches for ordinary development.

## Local placement

Clone the repository anywhere. Do not commit a machine's absolute checkout path or a username.

### Repository versus local

The repository holds the plain product only. A machine adds its own setup without changing tracked files:

- the settings file (`settings.env` in the settings folder, or a `.env` in the current folder during development): per-machine settings such as `UCL_MOODLE_URL`, `UNICOSM_PROVIDERS`, `UCL_PUBLIC_RELAY_ORIGIN`, `UCL_RELAY_MCP_URL`;
- the settings folder: `moodle-app-token.json`, `timetable.json`, browser profiles, caches. It is `%APPDATA%\unicosm` on Windows, `~/Library/Application Support/unicosm` on macOS and `~/.local/share/unicosm` on Linux; `UNICOSM_HOME` moves it. A `.local` folder next to `package.json` is used if it already exists;
- Cloudflare secrets: everything the relay needs;
- the operator's own records of a deployment's non-secret facts (project ID, relay hostname, device names, accounts), kept outside this repository.

Several checkouts can exist at once, for example `git worktree add ../unicosm-<topic> -b feature/<topic> origin/main` for a parallel session. Use a separate `UNICOSM_HOME` for each if their sign-ins should differ. Never commit settings or sign-in state.

Ordinary disposable generated state should remain inside the project/runtime and be ignored:

- `node_modules` and package caches;
- `dist` / build folders;
- test/coverage caches;
- document extraction caches;
- local indexes/vector stores;
- browser/session state;
- logs.


## Runtime

The current implementation uses:

```text
Node.js 24+
TypeScript
MCP TypeScript SDK v2
npm
```

The Python Primo implementation remains an independent child process launched through `uvx`; MCP v2 provides the parent server and the child client used to compose it.

Do not rewrite providers just to make every component use the same language.

## Setup

```powershell
cd unicosm
npm ci
Copy-Item .env.example .env
npm run check
npm run build
```

`.env` is loaded through `dotenv` and is gitignored. It is a local secret/config file, never a source-controlled configuration record. Settings can also live in `settings.env` in the settings folder (`unicosm setup` writes it); real environment variables win over both.

UCL Explore (Primo) support additionally requires `uvx` on `PATH`. If `uvx` is absent, the rest of the connector can still run and the Primo-backed tools report the missing dependency when invoked. A Syracuse library (`library.type: "syracuse"` in the profile) is plain HTTP and needs no `uvx`.

## Common commands

```powershell
npm run dev       # TypeScript stdio MCP during development
npm run typecheck # strict TypeScript validation
npm test          # deterministic unit tests
npm run build     # compile to dist/
npm run check     # typecheck + tests
npm start         # run compiled dist/index.js
npm run cli -- <command>   # the `unicosm` command from source (setup, status, serve, ...)
```

A relay companion can be run on demand on Windows for development:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Start
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Status
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Stop
```

Do not add startup scheduling by default. Authentication profiles and settings are never automatic-cleanup targets; only the document cache is disposable.

For interactive MCP inspection:

```powershell
npx @modelcontextprotocol/inspector npm run dev
```

Do not write normal application logs to stdout while using stdio MCP; stdout is the protocol channel. Use stderr/structured diagnostics that do not contain credentials.

## Source tree

```text
src/
├── index.ts               MCP server (stdio); registers Moodle + enabled optional modules
├── config.ts              environment → AppConfig (UNICOSM_PROVIDERS, Moodle token source, library type, Primo, Syracuse)
├── load-settings.ts, paths.ts, profiles.ts   settings files, the settings folder, university profiles
├── status.ts              `unicosm status`
├── updates.ts             "is there a newer release?" for connector_status and the Worker's /setup page
├── moodle/
│   ├── ws-client.ts       Moodle app API client: read-only allowlist, honest UA, pluginfile-only downloads
│   ├── token-client.ts    Moodle tools over the app API (same result shapes as browser-client)
│   ├── browser-client.ts  Moodle tools over the browser session; Panopto recordings
│   └── grades.ts, quiz.ts, announcements.ts, activity-search.ts   shared shapes and parsers
├── cli.ts                 the `unicosm` command
├── auth/                  sign-in commands (moodle-app, moodle-browser, union-browser) and verifiers
├── library/               runtime-agnostic clients, no Node/MCP imports, fetch passed in: syracuse.ts, libcal.ts + study-spaces.ts (study_spaces), citations.ts (Primo citations for the Worker)
├── timetable/             ical.ts (ical.js parsing), service.ts (shared timetable tools), local.ts (settings-file links, `signin timetable`)
├── providers/             MCP tool registration per provider (moodle, talis, primo, syracuse, discovery); union/ holds the Union reader
├── documents/, cache/     extraction and the disposable local document cache
├── modes/, setup/         the run modes (local, helper), guided setup, and setup from the chat (tools.ts)
└── chatgpt/               relay/ChatGPT app verifiers and companion
relay-worker/              Cloudflare relay (OAuth, helper/Worker routing); builtin/ answers tools on Cloudflare alone
scripts/                   build-mcpb.mjs (Claude Desktop extension), update-from-release.mjs (updates a button-made copy)
```

[`src/README.md`](../src/README.md) and [`docs/ARCHITECTURE.md`](ARCHITECTURE.md#repository-shape) describe the folders in more detail.

## Releasing

Update notices (in answers, `connector_status` and the Worker's `/setup` page) and the Update Unicosm workflow in button-made copies both read GitHub **releases**, not tags. `https://github.com/Playwhiteshark/unicosm/releases/latest` points only at the newest published release that is not a draft or a pre-release, so pushing a tag alone tells nobody and updates nothing.

To release `X.Y.Z`:

1. Set the version to `X.Y.Z` in `package.json` (and `package-lock.json`), `relay-worker/package.json`, `mcpb/manifest.json` and `plugin/.claude-plugin/plugin.json`, and the pinned `unicosm-mcp@X.Y.Z` in `plugin/.mcp.json`. A packaging test (`tests/packaging.test.ts`) fails when they disagree. What each one affects: the root `package.json` is what `connector_status` reports on a computer and, through `relay-worker/src/builtin/version.ts`, in the Worker, and what the updater compares with the release tag; `npm run build:mcpb` copies it into the built extension's manifest (and says when `mcpb/manifest.json` differed); `plugin.json` is what Claude Code shows for the plugin.
2. If the release fixes a security problem, set it in `security-releases.json`: `computer` to `X.Y.Z` if the fix matters on a computer (npm or the extension), `worker` if it matters in the Cloudflare Worker, both if both. Copies older than that number are told to update now; everyone else is told there is no hurry. Otherwise leave the file as it is, and never lower a number.
3. Merge to `main` with CI passing.
4. Publish a GitHub release from `main` whose tag is `vX.Y.Z`, matching `package.json` exactly. The updater accepts only tags of the form `vX.Y.Z` (optionally with a `-pre` suffix), and a copy is "already on" a release when its `package.json` version equals the tag without the `v`.
5. npm follows by itself: publishing the release starts `.github/workflows/publish-npm.yml`, which publishes `unicosm-mcp` X.Y.Z to npm (`prepublishOnly` runs `npm run check` and `npm run build` first), so that `npx -y unicosm-mcp@latest` matches the release. Check the run under **Actions**.
6. The downloads follow too: `.github/workflows/release-assets.yml` builds the Claude Desktop installer `unicosm.mcpb` (`npm run build:mcpb`, one file for Windows and macOS) and the ChatGPT plugin `unicosm-chatgpt-plugin.zip` (`npm run build:chatgpt-plugin`: the skill in `plugin/skills/unicosm` plus a `plugin.json` in OpenAI's portable plugin format, no MCP server) and attaches both to the release. The README links to `releases/latest/download/unicosm.mcpb`, so check the run: without the file that link is broken. For a release that already exists: **Actions** → **Release assets** → **Run workflow**, with the tag.

The npm workflow uses npm's trusted publishing: npm accepts a publish only from this repository's `publish-npm.yml`, proven by GitHub Actions, so there is no npm token to store or leak, and npm shows a provenance statement linking each version to its workflow run. It was set up once on npmjs.com (`unicosm-mcp` → **Settings** → **Trusted publishing** → GitHub Actions, this repository, workflow `publish-npm.yml`). What it does:

- It publishes the version in `package.json` at the release's tag, and stops if that differs from the tag.
- A version already on npm is skipped. A pre-release (`X.Y.Z-something`) goes to npm's `next` tag, not `latest`.
- It refuses a version older than npm's `latest`, so a late run for an old release can't move `npx -y unicosm-mcp@latest` back.
- To publish a release that already exists: **Actions** → **Publish to npm** → **Run workflow**, with the tag (for example `v0.5.0`).
- It runs only in this repository, never in a fork or a Deploy-button copy.

If a release changes anything in `.github/workflows`, say so in the release notes: button-made copies have to bring those files in by hand ([`RUN-MODES.md`](RUN-MODES.md#updating-a-worker-deployed-with-the-button)).

## Reuse and dependencies

The project policy is **reuse before rewrite**, but only after review.

Current approved provider reuse is recorded in `THIRD_PARTY.md`:

- a pinned `primo-mcp-server` Git commit through `uvx`.

Before adopting or upgrading a provider dependency, review:

- licence compatibility;
- maintenance/activity;
- dependency footprint;
- authentication handling;
- logging/redaction behavior;
- network scope;
- default write capabilities;
- whether the dependency still saves meaningful code/maintenance compared with the current adapter.

Do not expose every upstream tool. The parent connector is the product/security boundary and should register only explicitly approved Unicosm tools.

## Configuration and secrets

Safe non-secret defaults live in code or `.env.example`. Populated local values live in `.env` or the process environment.

Current local configuration includes:

```text
UCL_MOODLE_URL
UCL_MOODLE_TOKEN / MOODLE_TOKEN
UCL_MOODLE_APP_TOKEN_FILE
MOODLE_TIMEZONE
UNICOSM_PROVIDERS
UCL_STUDY_DISABLE_PRIMO
PRIMO_BASE_URL / PRIMO_VID / PRIMO_INSTITUTION_NAME / PRIMO_TAB_EVERYTHING / PRIMO_SCOPE_COMBINED   (Primo libraries only)
UCL_PUBLIC_RELAY_ORIGIN
UCL_RELAY_MCP_URL
UCL_READING_LISTS_BASE_URL
UCL_DISCOVERY_BASE_URL
UNICOSM_TIMETABLE_URL / UNICOSM_TIMETABLE_FILE   (calendar links; normally saved by `unicosm signin timetable`)
UNICOSM_UPDATE_CHECK                             (off: no update check and no notices)
```

`.env.example` documents each one (`UNICOSM_*` is the prefix for Unicosm's own settings; the old `STUDY_CONNECTOR_*` names still work). Never commit a real Moodle token, cookie/session state, browser profile or private signed URL. CI must not require a student's credentials.

The connector must remain useful in a clear partially configured state: public ReadingLists/Primo/Discovery functionality can exist while Moodle reports that authentication is not configured.

## Issues versus docs

- GitHub Issues track unfinished work, experiments, bugs and acceptance gaps.
- Docs/source describe current truth.

Do not leave an important architectural decision solely in a closed issue or chat transcript. Update the relevant doc before closing the issue.

Conversely, do not turn `README.md` into a live backlog. Future work belongs in issues once it is concrete enough to track.

## Commits

Keep commits scoped and descriptive. Do not bundle arbitrary unrelated local changes.

Never commit generated secrets/session state simply because it appears in the working tree. Before committing authentication or integration work, explicitly inspect the diff for credential-bearing files, URLs, request dumps and logs.

## Documentation updates

A change is not complete when it materially alters any of these without updating the corresponding doc:

- provider responsibility or source-of-truth rule;
- authentication mechanism;
- reused upstream dependency/pin;
- content/licensing boundary;
- public tool/service interface;
- cache/index behavior;
- local setup or test procedure;
- supported/unsupported provider actions.
