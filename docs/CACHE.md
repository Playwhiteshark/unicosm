# Local document cache and retrieval

## Purpose

The document cache is a **disposable local derivation** over study documents the user has already explicitly read through UCL Study Connector. It exists to make follow-up and cross-document questions fast without turning the connector into a Moodle crawler or source-of-truth database.

Provider systems remain authoritative. Deleting this cache must never delete or modify anything in Moodle or another provider.

## Location

Default local path:

```text
.local/document-cache/
```

Override it with:

```text
UCL_DOCUMENT_CACHE_DIR=<local path>
```

The default `.local/` tree is gitignored.

Reset the disposable cache with:

```powershell
npm run cache:clear
```

## What enters the cache

Content is cached only after an explicit supported document read. For the current UCL browser-session path:

```text
moodle_resources
 -> user/client explicitly selects one opaque fileId
 -> moodle_read_resource
 -> fresh Moodle visibility revalidation
 -> selected file fetch
 -> local extraction
 -> extracted result cached
```

`moodle_resources`, `moodle_course_outline`, metadata scans and `document_search` never fetch documents merely to populate the cache.

The current Moodle cache integration is enabled for the proven browser-session transport, where the parent connector has a stable `courseId + moduleId` identity. The optional token transport remains readable but is not cached until its stable upstream source identity is verified rather than guessed from a transient file handle.

## Stored record

Each record contains only derived/searchable information:

- provider name;
- stable source key, currently `moodle:course:<courseId>:module:<moduleId>`;
- document title and MIME type;
- extraction format;
- extracted text, bounded by the normal extraction limit;
- SHA-256 of the original downloaded text/file bytes;
- cache timestamp and truncation state;
- non-secret provenance such as Moodle course ID, module ID/name and section ID/number/name when available.

The cache does **not** store:

- Moodle cookies, sesskeys, SSO state or authorization headers;
- opaque browser `fileId` values;
- authenticated/signed final document URLs;
- raw downloaded document bytes;
- browser profiles or reusable auth state.

## Invalidation

UCL's proven `core_courseformat_get_state` course structure does not expose a reliable resource modified timestamp for this purpose. The connector therefore does not invent one.

On each explicit re-read of the same stable source, extraction computes SHA-256 from the original downloaded bytes (or source text for text resources):

- same stable source + same hash/text/format -> cache record is unchanged;
- same stable source + changed hash/text/format -> that source's cached derivation is replaced;
- removed/hidden Moodle resources still fail normal visibility revalidation before any read/cache update.

`document_search` itself performs **zero provider requests**. Therefore a provider-side change cannot be discovered during search alone; it is observed the next time that source is explicitly read. This is deliberate metadata-first/on-demand behavior, not a background freshness watcher.

## Retrieval

Public read-only tools:

```text
document_cache_status
document_search
```

`document_cache_status` reports the relative local path, schema version, cached-document count, total extracted characters and cached providers.

`document_search` performs local lexical/structural retrieval only. The initial implementation:

- chunks extracted text around Markdown headings and bounded character windows;
- tokenizes locally;
- uses BM25-style scoring;
- boosts title and heading term matches;
- returns bounded snippets with provider/source provenance;
- can filter by provider and Moodle course ID;
- returns at most 20 matches.

This is intentionally the first retrieval layer. No embeddings, vector database, cloud index or background service is required.

## Local verification

Use the actual public MCP tools without opening MCP Inspector:

```powershell
npm run verify:document-cache
```

This calls only `document_cache_status` and performs no provider request. Search the local cache with:

```powershell
npm run verify:document-cache -- --query "module selection"
```

Optional filters:

```powershell
npm run verify:document-cache -- --query "kinematics" --provider moodle --course-id <id> --limit 5
```

The verifier launches the real stdio connector but invokes only `document_cache_status` / `document_search`. It prints `providerRequestsPerformed: false`; a cache verification/search run should therefore require no Moodle navigation or document download.

## Failure behavior

The cache is acceleration, not infrastructure required to read authoritative sources. If a cache record is missing/corrupt or a local cache write fails:

- provider reads continue to work;
- corrupt records are ignored during local search;
- a successful `moodle_read_resource` still returns its extracted document even if the derived cache write fails.

The entire cache can always be deleted and rebuilt gradually by explicitly reading documents again.
