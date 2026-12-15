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

Do not maintain parallel release branches, alternate `main` branches or permanent feature branches for ordinary personal development.

## Local placement

Preferred editable source checkout:

```text
%USERPROFILE%\CODING STUFF\UCL-Study-Connector
```

Do not hard-code a username and do not commit the machine's absolute checkout path.

### GitHub versus local

GitHub holds the plain product only. A machine adds its own setup without changing tracked files:

- `.env` (gitignored): per-machine settings such as `UCL_MOODLE_URL`, `STUDY_CONNECTOR_PROVIDERS`, `UCL_PUBLIC_RELAY_ORIGIN`, `UCL_RELAY_MCP_URL`, `UCL_RUNTIME_URL`/`UCL_RUNTIME_TOKEN`;
- `.local/` (gitignored): `moodle-app-token.json`, browser profiles, `relay-accounts.json`, caches;
- Secret Manager and Cloudflare secrets: everything the hosted runtime and relay need;
- the owner's private operations records: the deployment's non-secret facts (project ID, relay hostname, Pi SSH alias, accounts), so that any agent can find them without them being in this repository.

Several checkouts can exist at once, for example `git worktree add ..\UCL-Study-Connector-<topic> -b feature/<topic> origin/main` for a parallel session. Each worktree has its own `.local/` and `.env`. Copy only what the task needs, and never commit either.

Ordinary disposable generated state should remain inside the project/runtime and be ignored:

- `node_modules` and package caches;
- `dist` / build folders;
- test/coverage caches;
- document extraction caches;
- local indexes/vector stores;
- browser/session state;
- logs.

Only intentionally retained release/build artifacts should be copied outside the source tree into the user's retained-artifact area.

## Runtime

The current implementation uses:

```text
Node.js 20+
TypeScript
MCP TypeScript SDK v2
npm
```

The runtime choice is justified by the provider composition architecture rather than by scaffolding preference: the maintained Moodle dependency is already a TypeScript MCP, while MCP v2 provides the parent server and legacy-compatible child client needed to compose it. The Python Primo implementation remains an independent child process launched through `uvx`.

Do not rewrite providers just to make every component use the same language.

## Setup

```powershell
cd "$env:USERPROFILE\CODING STUFF\UCL-Study-Connector"
npm ci
Copy-Item .env.example .env
npm run check
npm run build
```

`.env` is loaded through `dotenv` and is gitignored. It is a local secret/config file, never a source-controlled configuration record.

UCL Explore support additionally requires `uvx` on `PATH`. If `uvx` is absent, the rest of the connector can still run and the Primo-backed tools report the missing dependency when invoked.

## Common commands

```powershell
npm run dev       # TypeScript stdio MCP during development
npm run typecheck # strict TypeScript validation
npm test          # deterministic unit tests
npm run build     # compile to dist/
npm run check     # typecheck + tests
npm start         # run compiled dist/index.js
```

The optional Windows relay companion is manual/on-demand:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Start
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Status
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Stop
```

Projects Index exposes the same controls through the repository-owned `.local-windows-tools.json` launcher menu. Do not add startup scheduling by default. Only `.local/companion-windows/logs` and `.local/document-cache` are declared generic-cleanup safe; authentication profiles, `.env`, and launcher state are never automatic-cleanup targets.

For interactive MCP inspection:

```powershell
npx @modelcontextprotocol/inspector npm run dev
```

Do not write normal application logs to stdout while using stdio MCP; stdout is the protocol channel. Use stderr/structured diagnostics that do not contain credentials.

## Source tree

```text
src/
├── index.ts               MCP server (stdio); registers Moodle + enabled optional modules
├── config.ts              environment → AppConfig (STUDY_CONNECTOR_PROVIDERS, Moodle token source, Primo)
├── moodle/
│   ├── ws-client.ts       Moodle app API client: read-only allowlist, honest UA, pluginfile-only downloads
│   ├── token-client.ts    Moodle tools over the app API (same result shapes as browser-client)
│   ├── browser-client.ts  Moodle tools over the browser session; Panopto recordings
│   └── grades.ts, quiz.ts, announcements.ts, activity-search.ts   shared shapes and parsers
├── auth/                  sign-in commands (moodle-app, moodle-browser, union-browser) and verifiers
├── providers/             MCP tool registration per provider (moodle, union, talis, primo, discovery)
├── documents/, cache/     extraction and the disposable local document cache
├── hosted/                Cloud Run runtime, sign-in links, home-egress SOCKS
└── chatgpt/               relay/ChatGPT app verifiers and companion
relay-worker/              Cloudflare relay (OAuth, device/runtime routing)
deploy/                    Cloud Run, OCI and Pi egress deployment scripts (parameterised)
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

Do not expose every upstream tool. The parent connector is the product/security boundary and should register only explicitly approved UCL Study tools.

## Configuration and secrets

Safe non-secret defaults live in code or `.env.example`. Populated local values live in `.env` or the process environment.

Current local configuration includes:

```text
UCL_MOODLE_URL
UCL_MOODLE_TOKEN / MOODLE_TOKEN
UCL_MOODLE_APP_TOKEN_FILE
MOODLE_TIMEZONE
STUDY_CONNECTOR_PROVIDERS
UCL_STUDY_DISABLE_PRIMO
PRIMO_BASE_URL / PRIMO_VID / PRIMO_INSTITUTION_NAME / PRIMO_TAB_EVERYTHING / PRIMO_SCOPE_COMBINED
UCL_PUBLIC_RELAY_ORIGIN
UCL_RELAY_MCP_URL
UCL_READING_LISTS_BASE_URL
UCL_DISCOVERY_BASE_URL
```

`.env.example` documents each one. Never commit a real Moodle token, cookie/session state, browser profile or private signed URL. CI must not require the user's UCL credentials.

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

## Publishing

The plan is to make this repository public as the product (issue to be opened when work starts). In order:

1. Keep code and docs free of one deployment's facts (see "GitHub versus local" and `AGENTS.md`).
2. Clean the history with `git filter-repo --replace-text` on a fresh mirror clone. Replace the relay hostname, Pi SSH aliases and other deployment facts with placeholders, then review the full rewritten log.
3. Push the cleaned history to a **new** public repository. GitHub keeps every PR's original commits (`refs/pull/*`), so a cleaned force-push to this repository would still expose them once public.
4. Rename this repository to `<name>-archive`, archive it, and move open issues with `gh issue transfer`.
5. Point Cloud Run, the relay deploy and local clones at the new repository.

Nothing is made public without the owner's explicit approval.

