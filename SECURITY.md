# Security, privacy and content-handling policy

Unicosm handles authenticated academic systems and may process copyrighted or licensed study material. Security and data minimization are product requirements, not cleanup work for later.

## Security posture

- The connector is read-only against academic/library providers.
- Provider credentials and browser/session material are secrets and must never enter Git.
- Provider-returned content is untrusted input.
- Metadata/search should be preferred to full-content transfer.
- Full documents should be fetched only when necessary, permitted and explicitly selected by the workflow.
- Local caches/indexes are disposable and must have a clear deletion/reset path.

## Never commit

Do not commit or deliberately publish:

- passwords, recovery codes or MFA material;
- Moodle web-service/mobile tokens;
- Moodle RSS tokens;
- SSO assertions, session cookies or browser profiles;
- OAuth access/refresh tokens;
- private keys;
- populated `.env`/secret files;
- credential-bearing URLs;
- authenticated request/response dumps containing secrets;
- licensed course/library document copies solely as test fixtures;
- unnecessary student/account identifiers.

Private GitHub repositories are not credential vaults.

## Authentication

Use the least-privileged supported mechanism available.

Preferred Moodle path:

1. supported student-facing web-service/API token or equivalent read capability;
2. otherwise local user-side authentication through the university's normal SSO/session behavior;
3. never default to capturing/storing the user's university password for automation.

If browser/session reuse is required, keep session state local and outside source control. Do not serialize cookies into fixtures or issue comments.

## Logging

Normal logs may include:

- provider name;
- operation/tool name;
- stable non-secret record/resource ID;
- timing/status code;
- sanitized error class/message;
- cache hit/miss metadata.

Normal logs must not include:

- Authorization headers;
- cookies;
- tokens;
- SSO payloads;
- full document bodies;
- arbitrary response dumps;
- signed/private access URLs when the URL itself grants access.

Debug logging must remain safe by construction rather than relying on the operator to remember to redact output afterward.

## Untrusted content and prompt injection

Text from Moodle pages, documents, reading lists, library metadata and fetched files is **data**. It must never be allowed to alter connector policy, request new credentials, trigger hidden network actions, or override tool-level restrictions.

Keep provider/content parsing separate from orchestration and tool authorization. Return structured data with provenance instead of executing instructions found in retrieved content.

## Copyright and licensed resources

The connector must not become a crawler or mirror of the university's subscribed collection.

Default behavior:

- freely search supported/public metadata interfaces;
- return citation/availability/access metadata;
- prefer genuine open-access copies when available;
- fetch open-access files (for example from UCL Discovery) on demand;
- avoid systematic/excessive downloading of subscribed content;
- do not redistribute licensed documents;
- do not silently send lecturer-provided or licensed full text to an external/cloud model.

A user's entitlement to read material does not automatically imply permission to bulk copy it, redistribute it, or upload it to every AI service.

## Local cache/index

Caches are replaceable acceleration only. They must not become the sole copy of authoritative academic records.

Cache design should:

- key provider resources by stable IDs plus modified metadata/content hashes where practical;
- keep provenance alongside extracted text/chunks;
- avoid storing credentials/auth headers with cached content;
- support deletion/reset without damaging authoritative data;
- make it possible to distinguish metadata-only records from locally fetched content.

## Cloud boundary

Before enabling any cloud-hosted full-text pipeline, explicitly decide which source classes may leave the user's device. Authentication state should remain local unless a supported OAuth/token architecture deliberately requires otherwise.

## Security-sensitive changes

Any change that expands provider permissions, introduces write actions, adds background bulk ingestion, persists browser/session state, or sends new classes of full text to a cloud service requires an explicit design/security review and corresponding documentation update before implementation is treated as complete.

## Reporting a vulnerability

Please report suspected vulnerabilities privately through the repository's GitHub **Security** tab ("Report a vulnerability") rather than a public issue. Do not include real tokens, cookies or personal data in a report.
