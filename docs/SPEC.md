# Product specification

## Purpose

UCL Study Connector is a read-only study retrieval system that presents a coherent assistant-facing surface over several UCL academic/library providers without replacing any of them as the source of truth.

The project should make real study material easier to discover, retrieve and discuss while preserving provider provenance, access boundaries and licensing constraints.

## Target user experience

Representative requests:

- “What resources did they upload for Control 1 this week?”
- “Search all my modules for anything explaining PID tuning.”
- “Open the lecture slides on Laplace transforms and teach this section to me.”
- “What is on the reading list for this module?”
- “Find UCL Library books/papers on this topic.”
- “Is there an open-access copy I can actually read?”

The user should not need to know whether the answer comes from Moodle, Talis, Primo or UCL Discovery before asking the question.

## Source responsibilities

### UCL Moodle

Authoritative for:

- enrolled courses/modules as represented in Moodle;
- Moodle section/week/topic structure;
- Moodle Page/Book content;
- lecturer-provided resources/files;
- announcements and recent course activity where exposed.

Desired narrow tools:

```text
moodle_courses()
moodle_course_outline(course_id)        # implemented, with own completion state and rendered activity dates
moodle_course_grades(course_id)        # implemented: own user grade report, read-only
moodle_quiz_results(course_id, quiz_ids?)  # implemented: own quiz-page results, read-only
moodle_find_activity(query, course_ids?, modnames?)  # implemented: cross-course activity search with own completion
moodle_search(query, course_id?)
moodle_resource_metadata(resource_id)
moodle_fetch_resource(resource_id)
moodle_recent_activity(course_id?, since?)
moodle_announcements(course_id, since_days?, limit?)  # implemented: Announcements/News forum only, read-only
```

### ReadingLists@UCL / Talis Aspire

Authoritative for lecturer-curated reading-list structure and ordering.

Desired tools:

```text
reading_list_for_module(module_code, academic_year?)
reading_list_search(query)
reading_list_items(list_id)
```

Preserve list sections/order, essential/recommended labels where exposed, identifiers such as DOI/ISBN, and links back to the authoritative list.

### UCL Explore / Ex Libris Primo

Authoritative discovery surface for catalogue/article metadata, availability and access resolution.

Desired tools:

```text
library_search(query, type?, year?, peer_reviewed?)
library_record(record_id)
library_resolve_access(record_id)
library_cite(record_id, style?)
```

This adapter is for search, metadata and access resolution; it is not a bulk full-text downloader.

### UCL Discovery

Preferred UCL-hosted source for genuine open-access full text.

Desired tools:

```text
ucl_discovery_search(query, filters?)
ucl_discovery_record(id)
ucl_discovery_fetch_open_file(id)
```

## V1 functional scope

V1 should prove a useful end-to-end retrieval path rather than complete every provider feature.

### Moodle

- list real enrolled courses;
- inspect one real course's section/resource structure;
- search resource metadata and already-fetched permitted text;
- explicitly fetch a selected permitted PDF/PPTX/DOCX/HTML/Page/Book resource;
- preserve course/resource identity and authoritative URL;
- detect resource changes using stable IDs plus modified metadata/content hashes where available.

### Reading lists

- resolve a real module to its reading list;
- reproduce sections/order/items accurately;
- preserve importance labels and identifiers where exposed.

### Library discovery

- search UCL Explore metadata;
- retrieve a record;
- resolve authoritative UCL/DOI/full-text links;
- indicate known open-access availability without automatically downloading licensed content.

### UCL Discovery

- search public repository metadata;
- retrieve a record;
- fetch an actual OA file when the record exposes one.

### Documents and retrieval

Support, when content is permitted and fetched:

- PDF;
- PPTX;
- DOCX;
- HTML/Moodle Page;
- Moodle Book chapters;
- plain text.

Preserve page/slide/chapter/section structure where possible. Do not reduce everything to anonymous chunks.

## Normalized result requirements

Every assistant-facing result should retain enough provenance to identify:

- provider;
- stable source/resource/record ID;
- title;
- course/module/list context where applicable;
- authoritative URL;
- relevant modified/publication metadata;
- whether only metadata was searched or full content was fetched;
- structural location for extracted content where available (page, slide, chapter, section).

Provider-specific data that matters should not be discarded merely to satisfy one generic model.

## Retrieval behavior

Default flow:

```text
question
  -> choose relevant provider(s)
  -> metadata/search first
  -> resolve a specific resource/record
  -> fetch actual content only if needed and permitted
  -> type-aware extraction
  -> local disposable cache/index
  -> retrieve grounded passages
  -> answer with source provenance
```

A cache may avoid repeated downloads but must remain reconstructable from providers.

## V1 acceptance criteria

A first useful release must prove all of the following:

1. The connector returns the user's real enrolled Moodle course list.
2. It can inspect one real Moodle course's section/resource structure.
3. It can explicitly fetch one permitted course resource and support grounded questions about it.
4. It can search across already-fetched/allowed course resources with source attribution.
5. It can retrieve a real UCL module reading list with useful list structure.
6. It can search UCL Explore and return useful metadata plus authoritative access links.
7. It can retrieve and process a genuine OA file from UCL Discovery.
8. No provider write operation exists in V1.
9. Secrets/session material do not enter Git, normal logs or assistant-visible output.
10. Removing the local cache does not lose authoritative information; the cache can be rebuilt from providers.
11. ChatGPT client integration should expose the connector as one coherent app/tool surface rather than separate provider-specific apps. The connector itself remains client-agnostic.

## Explicit non-goals for V1

Do not add:

- Moodle assignment submission;
- Moodle editing;
- grade or completion-state changes;
- enrolment changes;
- library-account write actions;
- automatic whole-site Moodle mirroring;
- systematic/subscribed-library full-text crawling;
- Panopto integration unless separately justified after V1;
- task/deadline planning features already owned by other projects;
- a graphical UI merely to prove the connector;
- ChatGPT-specific architecture that prevents other MCP/service clients;
- generalized multi-university abstraction before the UCL path works;
- semantic/vector infrastructure before simpler retrieval proves insufficient.

## Delivery phases

### Phase 0 — repository bootstrap

Docs, ownership, security rules, source/test boundaries, standalone-project registration and first issue.

### Phase 1 — provider feasibility spikes

Prove Moodle auth/read/fetch first, then Talis, Primo and Discovery with minimal real calls.

### Phase 2 — normalized provider model

Introduce only the shared domain models justified by real provider outputs.

### Phase 3 — document extraction and local retrieval

Type-aware extraction, structural chunking, hash/modified-aware cache and local search/retrieval.

### Phase 4 — service/MCP surface

Expose the narrow read/search/fetch tools and test them in an MCP-capable client.

### Phase 5 — client integration

Connect ChatGPT through one custom MCP app backed by the complete UCL Study Connector. For a local/private deployment, prefer OpenAI Secure MCP Tunnel directly over the existing stdio server rather than adding a public endpoint solely for ChatGPT. Keep Moodle/browser/session/cache state on the user's machine.

### Phase 6 — optional expansion

Panopto, semantic cross-module search, reading-list-to-OA resolution, study-session helpers or reusable institution adapters only when real usage justifies them.
