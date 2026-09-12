# Testing strategy

Testing should prove provider behavior without turning real credentials or copyrighted course material into repository fixtures.

## Test layers

### Unit tests

Use deterministic sanitized fixtures for:

- provider payload parsing;
- provider-to-domain-model mapping;
- provenance preservation;
- document extraction behavior;
- cache key/invalidation logic;
- retrieval/ranking behavior;
- MCP/service input/output validation;
- error classification;
- redaction/log-safety behavior.

Fixtures must be synthetic or safely sanitized. Do not copy real authenticated Moodle pages, cookies, tokens or licensed documents into the repository for convenience.

### Contract/adapter tests

Where practical, keep adapter tests against recorded **non-secret public** responses or small synthetic responses that reflect the provider schema.

These tests should verify that provider-specific concepts survive normalization rather than being flattened away.

### Integration tests

Real-provider tests must be explicit and opt-in.

They may verify:

- Moodle site/user identification;
- course listing;
- one course outline;
- one explicitly selected permitted resource fetch;
- one Talis list resolution;
- one Primo metadata search/access resolution;
- one UCL Discovery OA record/file fetch.

Integration tests must obtain credentials/session material from a local secret/auth mechanism outside Git. They must not print secrets or full authenticated request dumps on failure.

### End-to-end tests

Once the service/MCP layer exists, test representative flows such as:

```text
module question
 -> Moodle course lookup
 -> resource selection
 -> explicit fetch
 -> extraction
 -> retrieval
 -> attributed result
```

and:

```text
literature question
 -> Primo search
 -> OA/access resolution
 -> Discovery record/file when available
 -> attributed result
```

## Authentication spike verification

The first Moodle spike is complete only when it can demonstrate, with real account access:

1. the chosen authentication/session method works locally;
2. enrolled courses can be listed;
3. one course outline can be retrieved;
4. one selected resource can be fetched;
5. normal logs/output contain no credential/session material;
6. session/credential state can be cleared/revoked/reset as appropriate;
7. `docs/AUTH.md` records the mechanism and limitations without recording the secret.

## Document fixtures

Create tiny purpose-built fixtures for each supported format rather than checking in real lecture material.

Useful synthetic fixture cases:

- PDF with headings and multiple pages;
- PPTX with slide titles, body text and notes;
- DOCX with heading hierarchy;
- HTML with headings, links and irrelevant navigation;
- Moodle-Book-like chapter hierarchy represented synthetically;
- malformed/unsupported file for failure handling.

Tests should assert structural locations such as page, slide, heading or chapter wherever the extractor claims to preserve them.

## Provenance invariants

Any result that can reach a client should be testable for the relevant provenance fields. At minimum, tests should prevent retrieval from returning a text chunk that can no longer be traced back to a provider and source/resource/record identity.

## Cache tests

Verify that:

- unchanged content can be reused;
- changed modified metadata/content hashes invalidate the right cached derivation;
- deleting the cache does not affect authoritative/provider data;
- cached content never includes credentials/auth headers;
- metadata-only and fetched/extracted states remain distinguishable.

## Security regression tests

When the stack exists, add tests for:

- redaction of Authorization/cookie/token values;
- refusal to treat retrieved document text as connector instructions;
- path-safe cache/file handling;
- no accidental write methods exposed through the V1 service/MCP schema;
- explicit gating of any full-content fetch;
- safe handling of signed/private URLs in logs.

## CI

Do not require real UCL credentials in ordinary CI.

CI should run deterministic tests using synthetic/sanitized fixtures. Real-provider checks are a local/manual or separately protected integration step unless a future secure test-account arrangement exists.
