# Development conventions

## Canonical branch

`main` is the only canonical long-lived branch.

For substantive work:

1. start from current `main`;
2. create a short-lived `feature/<name>` or `fix/<name>` branch;
3. keep the change scoped;
4. merge it back into `main` when complete;
5. delete the short-lived branch when no unique work remains.

Do not maintain parallel release branches, alternate `main` branches or permanent feature branches for ordinary personal development.

The initial empty-repository documentation bootstrap may land directly on `main`; normal implementation work should follow the branch rule above.

## Local placement

Preferred editable source checkout:

```text
%USERPROFILE%\CODING STUFF\UCL-Study-Connector
```

Do not hard-code a username and do not commit the machine's absolute checkout path.

Ordinary disposable generated state should remain inside the project/runtime and be ignored:

- virtual environments;
- `node_modules` or equivalent package caches;
- build/dist folders;
- test caches;
- document extraction caches;
- local indexes/vector stores;
- browser/session state;
- logs.

Only intentionally retained release/build artifacts should be copied outside the source tree into the user's retained-artifact area.

## Framework selection

No framework/runtime is chosen yet.

Do not add a language-specific project manifest merely to make the repository look started. The first Moodle authentication spike should answer questions such as:

- Is an official Moodle REST/web-service path available?
- If not, what local browser/session tooling is required?
- Which ecosystem has the safest and simplest support for that real transport?
- What document extraction libraries are mature enough for the required formats?
- What MCP/service runtime is natural once provider access works?

After the spike, record the decision in current-truth docs and then add the appropriate package/build manifests.

## Source tree

Until the framework is selected, `src/README.md` records the intended responsibility boundaries rather than placeholder code packages.

Once selected, prefer a structure roughly equivalent to:

```text
src/<package>/
  adapters/
  auth_or_transport/
  models/
  documents/
  retrieval/
  cache/
  service/
  mcp/
```

Exact names should follow the conventions of the chosen language.

## Issues versus docs

- GitHub Issues track unfinished work, experiments, bugs and acceptance gaps.
- Docs/source describe current truth.

Do not leave an important architectural decision solely in a closed issue or chat transcript. Update the relevant doc before closing the issue.

Conversely, do not turn `README.md` into a live backlog. Future work belongs in issues once it is concrete enough to track.

## Commits

Keep commits scoped and descriptive. Do not bundle arbitrary unrelated local changes.

Never commit generated secrets/session state simply because it appears in the working tree. Before committing authentication or integration work, explicitly inspect the diff for credential-bearing files, URLs, request dumps and logs.

## Dependencies

Before adopting a third-party Moodle/Primo/MCP project or code sample, review:

- licence compatibility;
- maintenance/activity;
- dependency footprint;
- authentication handling;
- logging/redaction behavior;
- network scope;
- default write capabilities;
- whether importing it is actually simpler than a narrow UCL-specific adapter.

Avoid dependencies that require broad provider permissions merely to expose a small read-only surface.

## Configuration and secrets

When a runtime is selected:

- commit only safe configuration defaults/examples;
- keep populated secrets/session stores outside Git;
- prefer OS/user secret storage or runtime-local protected configuration appropriate to the chosen stack;
- ensure the application can start with a clear “authentication/configuration required” state rather than falling back to embedded credentials.

## Documentation updates

A change is not complete when it materially alters any of these without updating the corresponding doc:

- provider responsibility or source-of-truth rule;
- authentication mechanism;
- content/licensing boundary;
- public tool/service interface;
- cache/index behavior;
- local setup or test procedure;
- supported/unsupported provider actions.
