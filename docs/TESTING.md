# Testing strategy

Testing should prove provider behavior without turning real credentials or copyrighted course material into repository fixtures.

## Current automated checks

Ordinary pull-request CI runs:

```text
npm install
npm run typecheck
npm test
npm run build
```

No UCL credentials are present in CI.

Current deterministic tests cover:

- Talis module/list URL construction and same-host export restrictions;
- UCL Discovery numeric record IDs and same-host `/id/eprint/` file restrictions;
- compact HTML extraction and rejection of off-host file links;
- document MIME/extension classification;
- selected text-resource passthrough;
- refusal to reinterpret unsupported embedded binaries;
- propagation of provider download errors into the extraction boundary.

These tests do not claim that a real UCL account/provider integration has been verified.

## Test layers

### Unit tests

Use deterministic sanitized fixtures for:

- provider payload parsing;
- URL/host/path restrictions;
- provider-to-domain-model mapping as shared models are added;
- provenance preservation;
- document extraction behavior;
- cache key/invalidation logic once a cache exists;
- retrieval/ranking behavior once retrieval exists;
- MCP/service input/output validation;
- error classification;
- redaction/log-safety behavior.

Fixtures must be synthetic or safely sanitized. Do not copy real authenticated Moodle pages, cookies, tokens or licensed documents into the repository for convenience.

### Contract/adapter tests

Where practical, keep adapter tests against recorded **non-secret public** responses or small synthetic responses that reflect the provider schema.

These tests should verify that provider-specific concepts survive normalization rather than being flattened away.

For child MCP dependencies, test the parent policy/mapping separately from real provider credentials. Upstream packages retain their own provider-protocol test suites; UCL Study Connector still needs integration verification that our selected tool mappings remain compatible after an upgrade.

### Integration tests

Real-provider tests must be explicit and opt-in.

They may verify:

- Moodle site/user identification;
- course listing;
- one course outline;
- one explicitly selected permitted resource fetch;
- one selected PDF/PPTX/DOCX extraction;
- one Talis list resolution;
- one Primo metadata search/access resolution;
- one UCL Discovery OA record/file fetch.

Integration tests must obtain credentials/session material from a local secret/auth mechanism outside Git. They must not print secrets or full authenticated request dumps on failure.

### End-to-end tests

Representative Moodle flow:

```text
module question
 -> Moodle course lookup
 -> resource selection
 -> opaque fileId
 -> upstream re-authorized explicit fetch
 -> officeparser extraction when supported
 -> attributed result
```

Future retrieval flow:

```text
selected/fetched resources
 -> extracted/cache entries
 -> lexical retrieval
 -> source-attributed answer material
```

Library flow:

```text
literature question
 -> Primo search
 -> record/access metadata
 -> Discovery record/file when an OA copy is known
 -> attributed result
```

## Authentication verification

Issue #1 is complete only when real UCL account access demonstrates:

1. the chosen authentication/session method works locally;
2. enrolled courses can be listed;
3. one course outline can be retrieved;
4. one selected resource can be fetched;
5. one selected supported document can be extracted through `moodle_read_resource`;
6. normal logs/output contain no credential/session material;
7. session/credential state can be cleared/revoked/reset as appropriate;
8. `docs/AUTH.md` records the mechanism and limitations without recording the secret.

## Document fixtures

Do not check in real lecture material. Create tiny purpose-built fixtures for each format when deeper parser regression coverage is needed.

Useful synthetic fixture cases:

- PDF with headings and multiple pages;
- PPTX with slide titles, body text and notes;
- DOCX with heading hierarchy;
- HTML with headings, links and irrelevant navigation;
- malformed/unsupported file for failure handling.

The actual binary format parsing is delegated to pinned `officeparser`; project tests should focus on our input/output/safety boundary and add small parser-integration fixtures only where they catch behavior relevant to this connector.

## Provenance invariants

Any result that can reach a client should be testable for the relevant provenance fields as normalized models/cache are added. Retrieval must never produce a text chunk that can no longer be traced back to a provider and source/resource/record identity.

## Future cache tests

When the disposable cache is implemented, verify that:

- unchanged content can be reused;
- changed modified metadata/content hashes invalidate the right cached derivation;
- deleting the cache does not affect authoritative/provider data;
- cached content never includes credentials/auth headers;
- metadata-only and fetched/extracted states remain distinguishable.

## Security regression tests

Maintain/add tests for:

- refusal of off-host/path provider file URLs;
- input/output size limits;
- redaction of Authorization/cookie/token values if logging grows;
- refusal to treat retrieved document text as connector instructions;
- path-safe future cache/file handling;
- no accidental write methods exposed through the V1 service/MCP schema;
- explicit gating of full-content fetch;
- safe handling of signed/private URLs in logs.

## CI

Do not require real UCL credentials in ordinary CI.

CI is deterministic and credential-free. Real-provider checks remain a local/manual or separately protected integration step unless a future secure test-account arrangement exists.
