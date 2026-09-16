# ChatGPT integration

## Goal

Expose the complete UCL Study Connector to **ordinary ChatGPT Chat** on the user's existing Plus account. The finished experience must not require Work, Codex, the desktop built-in browser, or a special development surface.

The assistant should route naturally across Moodle, the student's authenticated Students' Union UCL account, ReadingLists@UCL, UCL Explore/Primo, UCL Discovery and the local document cache without requiring the user to know which provider owns the answer.

## Production decision

The production Plus path is an **installable ChatGPT plugin/app** backed by a public HTTPS MCP relay and a paired outbound connection from the user's local UCL Study Connector.

```text
ordinary ChatGPT Chat (web / desktop / supported mobile surface)
  -> installed UCL Study Connector plugin/app
  -> public HTTPS MCP relay
  -> authenticated paired-device channel
  -> local UCL Study Connector on Windows
  -> Moodle / Students' Union UCL / ReadingLists / Primo / Discovery / local cache
```

OpenAI currently allows installed plugins/apps to be invoked from normal Chat using `@mention` or the `+` menu when the plugin is available on that surface. The Plugin Directory is visible across ChatGPT plans, while installation/invocation of a particular plugin can still depend on plan, surface, region and account capability.

Public MCP-backed plugins require a public production MCP URL and OpenAI review. OpenAI accepts MCP-only plugins and publishes approved plugins into the universal Plugins Directory shared by ChatGPT and Codex.

### Important Plus limitation

Direct private/custom MCP registration through ChatGPT Developer mode is **not the Plus path**. OpenAI's current Help Center documents Developer mode / full custom MCP app testing for ChatGPT Business and Enterprise/Edu workspaces, not consumer Plus accounts. The generic plugin developer documentation describes Developer mode as the MCP testing step, but explicitly notes that availability depends on the account/workspace.

Therefore, on this project:

- do not treat Settings -> Developer mode -> add MCP server as a valid Plus acceptance shortcut;
- do not require ChatGPT Work for routine use;
- use direct MCP clients, MCP Inspector, WebMCP, or other supported development surfaces only for engineering verification;
- for the user's actual Plus account, complete public plugin submission/review/publication, install/connect the approved plugin from the Plugin Directory, then perform acceptance in ordinary Chat.

See [`NORMAL-CHAT-PLUGIN-PLAN.md`](./NORMAL-CHAT-PLUGIN-PLAN.md) for the implementation plan.

## Development harnesses are not product dependencies

The localhost WebMCP probe/bridge is retained only as a **development and debugging harness**. It is useful for validating tool schemas, local call behavior, result shaping and provider flows before the public relay exists.

It is not an acceptable production UX because WebMCP site tools are currently tied to the ChatGPT desktop built-in browser/Work-Codex surface and disappear when the providing page closes.

See [`WEBMCP-INTEGRATION-PLAN.md`](./WEBMCP-INTEGRATION-PLAN.md) for the development harness.

Likewise, Secure MCP Tunnel remains useful for direct testing on supported developer surfaces, but it is not the Plus production delivery path.

## Target UX

After initial pairing/setup, normal use should look like:

- "What courses can you see on my Moodle?"
- "What societies am I actually a member of?"
- "What Students' Union events have I booked or got tickets for?"
- "What's on the reading list for this module?"
- "Find UCL Library material on visual SLAM."
- "Read the newest document in this Moodle section and explain it."
- "Search the documents you've already read for inverse kinematics."

For personal Union state, the assistant should prefer authenticated `union_account_section` results over public Students' Union listings. The published Union surface is deliberately narrow: memberships, bookings, tickets, orders, courses/training, submissions, elections and saved items. Profile editing, bank details, contact preferences and self-definition are not exposed.

No per-query terminal commands, no Work-mode requirement, and no need to keep a localhost page open.

The local companion may need to be running for fresh private/local data, and UCL or Students' Union UCL may occasionally require re-authentication when a local browser session expires.

## Provider readiness

Moodle authentication, real course/resource access, document extraction and local document retrieval are proven against the real account.

Students' Union UCL interactive authentication, private account-surface discovery, and reusable-session reads for all eight allowed sections are proven against the real account. See [`STUDENT-UNION-INTEGRATION.md`](./STUDENT-UNION-INTEGRATION.md).

ReadingLists@UCL, Primo/Explore and UCL Discovery are implemented but their real-provider acceptance is tracked separately in Issue #26. Transport work must not duplicate or mask provider-layer deficiencies.

## Definition of done

From an ordinary ChatGPT Chat conversation on the user's Plus account, the user can select/mention UCL Study Connector and ask a natural study question. ChatGPT itself invokes the appropriate connector tools and returns the requested private/public UCL information. Browser authentication state remains local, and Work/Codex/WebMCP are not required for actual use.
