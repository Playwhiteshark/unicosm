# Architecture

This document defines responsibility boundaries without selecting an implementation language or framework. Concrete package/module names may change after the first provider spike; these separations should not.

## Design goals

- keep provider-specific behavior isolated;
- preserve provider-native identity/provenance;
- keep authentication/session handling out of document/retrieval logic;
- fetch full content explicitly rather than by default;
- make cached/extracted state disposable;
- expose a narrow assistant-facing service/MCP surface;
- keep ChatGPT as a client rather than an architectural dependency.

## High-level flow

```text
client / assistant
      |
      v
study service / MCP tools
      |
      v
routing + orchestration
      |
      +------------------------------+
      |              |               |
 provider adapters   |          retrieval/search
      |              |               |
      v              |               |
 provider metadata   |               |
      |              |               |
      +------> explicit fetch --------+
                     |
              document extraction
                     |
             normalized structures
                     |
              disposable local cache
```

The orchestration layer should choose providers based on intent and available context, but adapters remain usable independently.

## Provider adapter boundary

Each provider adapter owns:

- provider-specific authentication/use of an already-authenticated transport;
- request construction and response parsing;
- provider-specific IDs/URLs/metadata;
- mapping into shared domain models where appropriate;
- provider-specific error classification;
- capability discovery when the provider's exposed functions vary.

An adapter should not own:

- generic document extraction;
- generic chunking/indexing;
- assistant-specific prompt logic;
- cross-provider search orchestration;
- unrelated provider credentials.

Initial adapters:

```text
moodle/
talis/
primo/
discovery/
```

Do not create a Panopto adapter until a supported use case and authentication path are justified.

## Authentication/transport boundary

Authentication is a cross-cutting security boundary but remains provider-specific in its actual mechanism.

The Moodle path is unresolved. The architecture must support either:

1. official Moodle API/web-service calls using a least-privileged supported credential; or
2. a local authenticated browser/session-backed read/fetch transport when UCL does not expose a suitable student API token.

The rest of the Moodle adapter should consume an authenticated transport/capability interface rather than assuming one credential format throughout the codebase.

See `AUTH.md`.

## Domain models

Introduce shared models only after real provider payloads are observed. Likely concepts include:

### Provenance

Minimum fields conceptually:

```text
provider
source_id
authoritative_url
retrieved_at
modified_or_published_at?
content_state: metadata_only | fetched | extracted
```

### Course / module

Possible fields:

```text
provider course id
module/course code?
title
academic year?
source URL
```

### Course resource

Possible fields:

```text
resource id
title
resource type
course/section context
modified timestamp?
content/file URLs when non-secret and safe
provenance
```

### Reading-list item

Keep Talis list/section/order/importance metadata rather than flattening it into a generic citation.

### Library record

Keep discovery metadata, identifiers (DOI/ISBN/etc.), availability/access links and OA status separate from actual full-text content.

### Document

A fetched/extracted document should preserve:

```text
source provenance
media/type
content hash
structural units (page/slide/chapter/section)
extracted text
extraction diagnostics
```

## Metadata versus content

The system must explicitly distinguish:

- a record whose metadata was discovered;
- a resource the user is entitled to access but which has not been fetched;
- a locally fetched file/text body;
- extracted/indexed content derived from that fetch.

This distinction is important for performance, licensing and answering questions accurately.

## Document pipeline

For explicitly selected permitted content:

```text
provider resource
 -> fetch bytes/text
 -> determine media type
 -> type-aware extraction
 -> preserve structure
 -> normalize document representation
 -> compute content hash
 -> cache/index locally
 -> retrieve relevant structural units
```

Initial extraction targets:

- PDF — preserve page numbers where possible;
- PPTX — preserve slide numbers/titles/notes when available and useful;
- DOCX — preserve headings/paragraph structure;
- HTML/Moodle Page — preserve headings/links and meaningful DOM structure;
- Moodle Book — preserve chapter/subchapter identity;
- plain text.

Avoid OCR unless the content genuinely requires it; image/diagram understanding can be added later as a separate multimodal concern.

## Cache and invalidation

A cache is an optimization, not a database of record.

Prefer keys based on:

```text
provider + stable source id + provider modified metadata + content hash
```

when those values are available. Arbitrary TTL alone should not define correctness.

The cache must be removable without losing authoritative data. Re-fetch/rebuild should restore it.

## Retrieval

Start simple. Exact/lexical search over metadata and extracted text may be enough for early versions. Do not commit to vector infrastructure until real use demonstrates a retrieval gap.

Retrieval output must carry provenance and structural locations through to the caller.

## Service / MCP boundary

Expose study-oriented operations, not raw provider internals. A useful tool should answer a real user intent and return structured attributable data.

Examples:

```text
moodle_courses
moodle_course_outline
moodle_search
moodle_fetch_resource
reading_list_for_module
reading_list_search
library_search
library_record
library_resolve_access
ucl_discovery_search
ucl_discovery_fetch_open_file
```

The MCP/service layer may orchestrate multiple adapters, but provider logic should remain testable without MCP.

## Error model

Callers should be able to distinguish at least:

- authentication required/expired;
- permission/access denied;
- provider unavailable/rate limited;
- record/resource not found;
- unsupported content type;
- extraction failure;
- content not fetched because policy/permission forbids it;
- local cache/index failure.

Do not convert all failures into generic empty results.

## Likely implementation shape after framework selection

The exact names are intentionally provisional:

```text
src/<package>/
├── adapters/
│   ├── moodle/
│   ├── talis/
│   ├── primo/
│   └── discovery/
├── auth_or_transport/
├── models/
├── documents/
├── retrieval/
├── cache/
├── service/
└── mcp/

tests/
├── fixtures/
├── unit/
└── integration/
```

Create this actual code tree only once the chosen language/runtime is justified by the authentication/provider experiments.
