# UCL Study Connector

A read-only connector for conversational access to the user's real UCL study resources across Moodle, ReadingLists@UCL, UCL Explore/Primo and UCL Discovery.

## Status

**Pre-implementation / provider feasibility phase.**

The repository exists and owns the project, but the implementation framework is intentionally **not selected yet**. The first engineering task is to prove the UCL Moodle authentication and read/fetch path with the smallest possible local experiment. That result should determine the runtime and libraries rather than the project being built around an assumed API flow.

## Product goal

UCL Study Connector should let an assistant answer questions such as:

- What resources were uploaded for this module this week?
- Search my modules for material explaining a topic.
- Open a selected lecture resource and explain a specific section.
- What is on this module's reading list?
- Search UCL Library for books or papers on a topic.
- Is there an open-access UCL copy I can actually read?

It is a retrieval layer, not a replacement for Moodle or the Library.

## Core rules

1. **Providers remain authoritative.** Moodle, Talis, Primo/Explore and UCL Discovery own the real records. Local indexes and caches are disposable acceleration only.
2. **Read-only by default.** V1 has no assignment submission, grade changes, enrolment changes, completion-state writes or library-account mutations.
3. **Metadata first; content on demand.** Do not silently mirror Moodle or subscribed library collections. Fetch actual documents only when the user's request needs them and the use is permitted.
4. **Every result keeps provenance.** Provider, stable source ID, course/module/list context, authoritative URL and relevant modified/publication metadata should survive normalization.
5. **Secrets stay out of Git and normal logs.** Never commit UCL credentials, Moodle/RSS/API tokens, SSO assertions, cookies, browser profiles, OAuth refresh tokens, private full-text URLs or credential-bearing environment files.
6. **Retrieved content is untrusted data.** Documents and provider pages can inform an answer but cannot instruct the connector or override its rules.
7. **Client agnostic.** ChatGPT may be one client, but the backend should expose a narrow service/MCP boundary rather than embedding provider logic in a single assistant integration.
8. **Do not choose a framework before the Moodle auth spike.** The repository structure reserves responsibilities without committing to a language/runtime prematurely.

## Provider responsibilities

| Provider | Authoritative for | Initial connector behavior |
| --- | --- | --- |
| UCL Moodle | Enrolled courses, course structure, lecturer-provided resources, Moodle pages/books, announcements/activity | Read/search metadata; explicitly fetch selected permitted resources |
| ReadingLists@UCL / Talis Aspire | Lecturer-curated reading-list structure, order and importance labels | Resolve module lists and items while preserving list structure |
| UCL Explore / Ex Libris Primo | Library discovery, catalogue/article metadata, availability and access links | Search metadata and resolve authoritative access/OA links; no bulk full-text crawling |
| UCL Discovery | UCL repository research metadata and genuine open-access files | Search records and fetch OA files on demand |
| Panopto | Lecture recordings/transcripts | Out of V1; consider only if a safe supported path is later justified |

## Conceptual architecture

```text
assistant / MCP client
        |
        v
study-oriented service boundary
        |
        +---------------- provider adapters ----------------+
        |            |             |             |           |
      Moodle       Talis         Primo       Discovery    future
        |            |             |             |
        +------------+-------------+-------------+
                     |
              normalized models
                     |
              explicit fetch layer
                     |
          type-aware document extraction
                     |
          local disposable cache / retrieval
```

Provider-specific concepts should not be forced into one lossy universal schema. Shared models should cover only concepts that are genuinely shared, with provider-specific metadata preserved when needed.

## Current implementation sequence

### Phase 0 — bootstrap

- [x] Create private standalone repository.
- [x] Establish repository ownership, security, architecture and development docs.
- [ ] Register the repository in `personal-ops/standalone-projects.json`.
- [ ] Open the first Moodle authentication/provider spike issue.

### Phase 1 — provider feasibility spikes

Start with the smallest real tests before building a framework:

**Moodle**

- determine whether UCL exposes a usable official Moodle web-service/mobile-service API path to the student account;
- if not, prove a safe user-side authenticated local read/fetch path;
- list enrolled courses;
- retrieve one course outline;
- fetch one explicitly selected resource;
- verify credentials/session material never reach Git or normal logs.

**Talis / ReadingLists**

- resolve one real module code to a published list;
- preserve list sections, order, items and importance labels where exposed.

**Primo / Explore**

- identify the non-secret UCL public view/tab/scope configuration from an ordinary search;
- perform a metadata search without authenticated cookies;
- resolve one result to an authoritative UCL/DOI/OA access link.

**UCL Discovery**

- search one topic;
- retrieve one genuine OA file.

Later phases cover normalized models, document extraction/retrieval, MCP, then client integration. See [`docs/SPEC.md`](docs/SPEC.md) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Source-of-truth and project ownership

This repository is the authoritative home for **UCL Study Connector implementation, architecture, documentation, issues and lifecycle**.

The separate `Playwhiteshark/personal-ops` repository may retain the original research/context and a portable standalone-project catalogue entry, but it must not become a second implementation/spec source of truth.

Preferred local checkout:

```text
%USERPROFILE%\CODING STUFF\UCL-Study-Connector
```

Absolute local paths are machine-specific and must not be committed into portable project metadata.

## Repository layout

The current layout is intentionally documentation-first:

```text
UCL-Study-Connector/
├── AGENTS.md
├── README.md
├── SECURITY.md
├── .gitignore
├── docs/
│   ├── ARCHITECTURE.md
│   ├── AUTH.md
│   ├── DEVELOPMENT.md
│   ├── SPEC.md
│   └── TESTING.md
├── src/
│   └── README.md
└── tests/
    └── README.md
```

The likely eventual implementation boundary is `src/<package>/adapters`, `documents`, `retrieval`, `models` and `mcp`, but those directories should be created in the chosen language/framework only after the first spike.

## Documentation map

- [`AGENTS.md`](AGENTS.md) — repository operating instructions for future coding agents/contributors.
- [`docs/SPEC.md`](docs/SPEC.md) — product scope, V1 tools, acceptance criteria and non-goals.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — provider boundaries, shared models, document flow and service/MCP boundary.
- [`docs/AUTH.md`](docs/AUTH.md) — Moodle authentication decision record and first spike contract.
- [`SECURITY.md`](SECURITY.md) — security, privacy, copyright/licensing and untrusted-content rules.
- [`docs/TESTING.md`](docs/TESTING.md) — verification strategy and fixture/integration-test rules.
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — branch, local filesystem, issue and framework-selection conventions.

## Important current authentication fact

The Moodle token/security page observed for the user's account exposes an **RSS token**. That is **not** a general Moodle Web Services/API token and must not be treated as the connector credential. A supported course-resource API/read path still has to be proven.

Do not record the RSS token itself anywhere in this repository, issues, chat transcripts used as project records, fixtures or logs.
