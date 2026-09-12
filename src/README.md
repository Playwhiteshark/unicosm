# Source tree

No implementation framework has been selected yet.

This directory intentionally contains only this boundary document until the first Moodle authentication/provider spike establishes the real transport requirements.

When implementation starts, create a language-idiomatic package that preserves these responsibilities:

```text
adapters/
  moodle/
  talis/
  primo/
  discovery/
auth_or_transport/
models/
documents/
retrieval/
cache/
service/
mcp/
```

These names are conceptual rather than mandatory. The important rule is separation of concerns:

- provider adapters own provider-specific requests/parsing/identity;
- auth/session transport is isolated from document/retrieval logic;
- shared models preserve provenance;
- document extraction is provider-agnostic once content has been explicitly fetched;
- cache/index state is disposable;
- MCP/service exposes study-oriented read/search/fetch operations rather than raw provider internals.

Do not add placeholder code packages or a framework manifest until the authentication spike justifies the stack.
