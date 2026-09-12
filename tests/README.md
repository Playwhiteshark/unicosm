# Test tree

The test hierarchy should be created in the conventions of the implementation framework once selected.

Intended responsibilities:

```text
fixtures/      synthetic or safely sanitized provider/document inputs
unit/          deterministic parsing, models, extraction, cache, retrieval and redaction tests
integration/   explicit opt-in real-provider tests using local auth/secrets outside Git
```

Do not use real UCL credentials, browser sessions, authenticated request dumps or licensed lecture/library documents as repository fixtures.

See [`../docs/TESTING.md`](../docs/TESTING.md) for the full verification contract.
