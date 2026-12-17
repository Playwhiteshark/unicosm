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

- the settings file (`settings.env` in the settings folder, or a `.env` in the current folder during development): per-machine settings such as `UCL_MOODLE_URL`, `UNICOSM_PROVIDERS`, `UCL_PUBLIC_RELAY_ORIGIN`, `UCL_RELAY_MCP_URL`, `UCL_RUNTIME_URL`/`UCL_RUNTIME_TOKEN`;
- the settings folder: `moodle-app-token.json`, `timetable.json`, browser profiles, caches. It is `%APPDATA%\unicosm` on Windows, `~/Library/Application Support/unicosm` on macOS and `~/.local/share/unicosm` on Linux; `UNICOSM_HOME` moves it. A `.local` folder next to `package.json` is used if it already exists;
- Secret Manager and Cloudflare secrets: everything the hosted runtime and relay need;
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
Node.js 22+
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
├── modes/, setup/         the three run modes and guided setup
├── hosted/                server runtime, sign-in links, egress SOCKS
└── chatgpt/               relay/ChatGPT app verifiers and companion
relay-worker/              Cloudflare relay (OAuth, device/runtime routing)
deploy/                    Cloud Run, OCI and home-egress examples (parameterised)
```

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
