# WebMCP development harness

## Status

WebMCP is a development and debugging path only. It is not the production UCL Study Connector transport.

The finished product must work from ordinary ChatGPT Chat on Plus. The production design is documented in [`NORMAL-CHAT-PLUGIN-PLAN.md`](./NORMAL-CHAT-PLUGIN-PLAN.md): an installable ChatGPT plugin/app talks to a public MCP relay, which forwards approved requests to a paired local companion running the existing UCL Study Connector.

## Existing capability probe

Run:

```powershell
npm run probe:webmcp
```

The probe serves `http://127.0.0.1:43127/` and registers one harmless read-only tool:

```text
ucl_bridge_probe()
```

It does not start the UCL MCP server and does not access Moodle or UCL data.

The probe is useful for testing localhost WebMCP support, tool discovery, and metadata while we develop. Passing or failing it does not change the ordinary-Chat production requirement.

## Optional local bridge harness

If it helps during implementation, a local MCP-to-WebMCP harness may expose the same assistant-safe subset planned for production:

```text
connector_status
document_cache_status
document_search
moodle_status
moodle_courses
moodle_course_outline
moodle_resources
moodle_read_resource
reading_list_for_module
reading_list_items
library_search
library_record
library_suggest
library_cite
ucl_discovery_record
```

Raw binary/resource-returning tools remain excluded from assistant-facing transport until there is a bounded text-safe path.

The harness should reuse the real stdio MCP server through the official MCP client rather than duplicate provider logic.

## Local safety requirements

Any local harness must bind only to loopback, reject unexpected hosts, expose only the approved read-only tool set, keep outputs bounded, avoid returning authentication/session material, and treat retrieved Moodle/library/document content as untrusted data.

## Development acceptance

WebMCP can help us validate tool discovery, descriptions, schemas, selection behavior, result shaping, and local MCP calls conversationally before public relay deployment.

It is not product acceptance.

## Product acceptance

See [`NORMAL-CHAT-PLUGIN-PLAN.md`](./NORMAL-CHAT-PLUGIN-PLAN.md). The real definition of done is ordinary ChatGPT Chat on Plus invoking the installed UCL Study Connector plugin, with the paired local companion executing fresh/private UCL calls.
