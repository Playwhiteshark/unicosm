# Product specification

## Purpose

Unicosm is an independent, read-only connector that lets AI assistants read a student's own university material: Moodle, plus optional lecture recordings (Panopto), the student's timetable (their own calendar link plus Moodle deadlines), reading lists (Talis), library search (Primo, or Archimed Syracuse catalogues), free library study spaces (Springshare LibCal), UCL Discovery and the Students' Union UCL account. It presents one coherent assistant-facing surface without replacing any provider as the source of truth. It comes set up for UCL (the "UCL profile"); other universities use another profile (`UNICOSM_PROFILE`, see the README). It is not affiliated with UCL or Students' Union UCL.

The project should make real study material easier to discover, retrieve and discuss while preserving provider provenance, access boundaries and licensing constraints.

## Target user experience

Representative requests:

- “What resources did they upload for Control 1 this week?”
- “Search all my modules for anything explaining PID tuning.”
- “Open the lecture slides on Laplace transforms and teach this section to me.”
- “What is on the reading list for this module?”
- “Find UCL Library books/papers on this topic.”
- “Is there an open-access copy I can actually read?”
- “Where is my next lab, and what's due this week?”
- “Is there a free group study room in the Science Library at 2pm tomorrow?”

The user should not need to know whether the answer comes from Moodle, Talis, Primo or UCL Discovery before asking the question. The examples below use the UCL profile.

## Source responsibilities

### UCL Moodle

Authoritative for:

- enrolled courses/modules as represented in Moodle;
- Moodle section/week/topic structure;
- Moodle Page/Book content;
- lecturer-provided resources/files;
- announcements and recent course activity where exposed.

Narrow tools (the ones marked as not implemented are candidates, not promises):

```text
moodle_courses()
moodle_course_outline(course_id)        # implemented, with own completion state and rendered activity dates
moodle_course_grades(course_id)        # implemented: own user grade report, read-only
moodle_quiz_results(course_id, quiz_ids?)  # implemented: own quiz-page results, read-only
moodle_find_activity(query, course_ids?, modnames?)  # implemented: cross-course activity search with own completion
moodle_resources(course_id)             # implemented: metadata only, opaque file ids
moodle_fetch_resource / moodle_read_resource(file_id)   # implemented: one explicitly selected file
moodle_recordings / moodle_recording_transcript  # implemented: Panopto, optional module (browser session on a computer, Panopto API in the Worker)
moodle_search(query, course_id?)        # not implemented
moodle_changes(since? | since_days?, course_ids?, limit?)  # implemented: Moodle's own updates-since record for current courses, nothing stored
moodle_announcements(course_id, since_days?, limit?)  # implemented: Announcements/News forum only, read-only
```

### ReadingLists@UCL / Talis Aspire

Authoritative for lecturer-curated reading-list structure and ordering.

Tools:

```text
reading_list_for_module(module_code, academic_year?)   # implemented
reading_list_items(list_id)                           # implemented
reading_list_search(query)                            # not implemented
```

Preserve list sections/order, essential/recommended labels where exposed, identifiers such as DOI/ISBN, and links back to the authoritative list.

### UCL Explore / Ex Libris Primo

Authoritative discovery surface for catalogue/article metadata, availability and access resolution.

Tools:

```text
library_search(query, type?, year?, peer_reviewed?)   # implemented
library_record(record_id)                            # implemented
library_suggest(...)                                 # implemented
library_cite(record_id, style?)                      # implemented
library_resolve_access(record_id)                    # not implemented
```

This adapter is for search, metadata and access resolution; it is not a bulk full-text downloader.

### UCL Discovery

Preferred UCL-hosted source for genuine open-access full text.

Tools:

```text
ucl_discovery_record(id)                # implemented
ucl_discovery_fetch_open_file(id)       # implemented
ucl_discovery_search(query, filters?)   # not implemented
```

### Students' Union UCL

Authoritative for the student's own account state (memberships, bookings, tickets, orders, courses/training, submissions, elections, saved items), through `union_status` and `union_account_section`. See [`STUDENT-UNION-INTEGRATION.md`](./STUDENT-UNION-INTEGRATION.md).

### Timetable

The student's own calendar feeds (the private iCal link from their university's timetable, or a calendar they already keep it in) are authoritative for scheduled events: lectures, labs, tutorials, rooms. Moodle's calendar is authoritative for their activity deadlines.

```text
timetable_events(from?, to?, days?, query?, includeDeadlines?, limit?)   # implemented
timetable_next(query?, after?, includeDeadlines?)                         # implemented
```

Up to 5 https (or `webcal://`) links, refreshed at most every 30 minutes. Moodle deadlines come from `core_calendar_get_action_events_by_timesort` and need only the Moodle sign-in. A calendar link is a secret and is never shown in full.

### Library study spaces (Springshare LibCal)

The library's public LibCal booking system is authoritative for which rooms, pods and seats are free.

```text
study_spaces(location?, date?, from?, to?, kind?, minCapacity?, minMinutes?)   # implemented
```

Read-only: it returns free times and the booking link, and never books. Places and room groups come from the profile's `studySpaces`.

## Where the tools run

The same tool names and result shapes are served wherever Unicosm runs ([`RUN-MODES.md`](./RUN-MODES.md)). On a computer (including an always-on helper) every tool is available. In the Cloudflare-only way, the relay Worker serves every relay tool itself: `connector_status`, the Moodle tools, the Students' Union tools, the timetable, reading lists, the library tools (`library_record`, `library_suggest` and `library_cite` on Primo), `ucl_discovery_record` and `study_spaces`. Recordings there use the student's own Panopto API client, and `document_search` covers files and transcripts read in the Worker. When a computer helper is connected too, the computer answers first and the Worker answers when the computer is offline, too slow or can't answer that call (a lapsed sign-in, a module it doesn't have); `connector_status`, `document_cache_status` and `document_search` combine both. The routing is described in [`ARCHITECTURE.md`](./ARCHITECTURE.md#relay-worker-built-in-runtime).

## V1 functional scope

V1 proves a useful end-to-end retrieval path rather than complete every provider feature.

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

A cache may avoid repeated downloads but must remain reconstructable from providers. On a computer the cache is local; in the Cloudflare-only Worker it is in the student's own Durable Object (see [`SECURITY.md`](../SECURITY.md#worker-document-cache)).

## Acceptance criteria

A release is useful when it can do all of the following (`docs/TESTING.md` lists the checks):

1. The connector returns the student's real enrolled Moodle course list.
2. It can inspect one real Moodle course's section/resource structure.
3. It can explicitly fetch one permitted course resource and support grounded questions about it.
4. It can search across already-fetched/allowed course resources with source attribution.
5. It can retrieve a real module reading list with useful list structure.
6. It can search the library catalogue and return useful metadata plus authoritative access links.
7. It can retrieve and process a genuine OA file from UCL Discovery.
8. No provider write operation exists.
9. Secrets/session material do not enter Git, normal logs or assistant-visible output.
10. Removing the local cache does not lose authoritative information; the cache can be rebuilt from providers.
11. Client integration (for example ChatGPT) exposes the connector as one coherent app/tool surface rather than separate provider-specific apps. The connector itself remains client-agnostic.

## Non-goals

Do not add:

- Moodle assignment submission;
- Moodle editing;
- grade or completion-state changes;
- enrolment changes;
- library-account write actions;
- automatic whole-site Moodle mirroring;
- systematic/subscribed-library full-text crawling;
- task/deadline planning features already owned by other projects;
- a graphical UI merely to prove the connector;
- ChatGPT-specific architecture that prevents other MCP/service clients;
- provider writes of any kind;
- semantic/vector infrastructure before simpler retrieval proves insufficient.

## Scope beyond the current tools

Semantic cross-module search, reading-list-to-open-access resolution, study-session helpers or further university profiles belong here only when real usage justifies them. Track concrete work as issues, not in this document.
