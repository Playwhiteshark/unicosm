# ChatGPT integration

## Goal

Expose the complete UCL Study Connector to **ordinary ChatGPT Chat** on the user's existing Plus account. The finished experience must not require Work, Codex, the desktop built-in browser, or a special development surface.

The assistant should route naturally across Moodle, the student's authenticated Students' Union UCL account, ReadingLists@UCL, UCL Explore/Primo, UCL Discovery and the document cache without requiring the user to know which provider owns the answer.

A further production requirement is now explicit:

> **Normal ChatGPT use must continue to work when the user's Windows laptop is powered off, with $0 recurring hosting cost.**

## Production direction

The ChatGPT-facing boundary remains an **installable ChatGPT plugin/app** backed by the existing public HTTPS MCP/OAuth relay. What changes is the provider runtime behind that relay.

The old production assumption was a paired Windows companion:

```text
ordinary ChatGPT Chat
  -> UCL Study Connector plugin/app
  -> public Cloudflare MCP/OAuth relay
  -> paired-device channel
  -> local Windows connector
```

That is still a valid development/local mode, but it is **not the final production topology** because private Moodle/Union reads and the local cache disappear when the laptop is off.

The target production shape is:

```text
ordinary ChatGPT Chat
  -> installed UCL Study Connector plugin/app
  -> public Cloudflare MCP/OAuth relay
  -> hosted connector runtime
  -> Moodle / Students' Union UCL / ReadingLists / Primo / Discovery / cache
```

The implementation should preserve the current provider logic rather than rebuild it unnecessarily.

### Zero-cost hosting decision

See [`HOSTING.md`](./HOSTING.md) for the full research record.

The current implementation order is:

1. **Oracle Cloud Always Free Ampere A1 VM spike** — run the existing `DeviceCompanion` + stdio connector essentially unchanged on an Ubuntu ARM64 VM with persistent encrypted disk. This is the smallest migration from the Windows companion and the current Always Free allocation is large enough for Chromium/Playwright.
2. If Oracle capacity/reclamation makes that UX unreliable, move to **Google Cloud Run request-based compute + external free state storage** (Cloudflare R2 / SQLite-backed Durable Object). This removes the always-on VM requirement but requires a deliberate persistence/transport refactor.

Railway/Fly/Hetzner/paid Render are not production candidates while the $0 recurring-cost requirement remains in force.

OCI Always Free is not equivalent to a paid uptime SLA: Oracle documents that idle Always Free compute may be reclaimed and that free capacity can be unavailable. The OCI spike must therefore test operational reliability as well as functional correctness.

## ChatGPT plugin path

OpenAI currently allows installed plugins/apps to be invoked from normal Chat when the plugin is available on that surface. Public MCP-backed plugins require a public production MCP URL and review/publication through the supported plugin path.

### Important Plus limitation

Direct private/custom MCP registration through ChatGPT Developer mode is **not the Plus production path**. Development surfaces may be used to verify MCP behavior, but routine use must not depend on Work/Codex or a developer-only registration flow.

Therefore, on this project:

- do not treat Settings -> Developer mode -> add MCP server as the Plus acceptance shortcut;
- do not require ChatGPT Work for routine use;
- use direct MCP clients, MCP Inspector or other supported development surfaces only for engineering verification;
- complete the public plugin/app publication/install path for actual ordinary-Chat acceptance.

See [`NORMAL-CHAT-PLUGIN-PLAN.md`](./NORMAL-CHAT-PLUGIN-PLAN.md) for the plugin-side implementation plan.

## Development harnesses are not product dependencies

The localhost WebMCP probe/bridge remains a **development and debugging harness** only. It can validate tool schemas, local call behavior, result shaping and provider flows before production hosting is complete.

Likewise, the Windows `DeviceCompanion` remains valuable for local development and as the implementation base for the first hosted VM spike. It is not itself the final availability boundary.

## Target UX

After initial setup, normal use should look like:

- "What courses can you see on my Moodle?"
- "What societies am I actually a member of?"
- "What Students' Union events have I booked or got tickets for?"
- "What's on the reading list for this module?"
- "Find UCL Library material on visual SLAM."
- "Read the newest document in this Moodle section and explain it."
- "Search the documents you've already read for inverse kinematics."

For personal Union state, the assistant should prefer authenticated `union_account_section` results over public Students' Union listings. The published Union surface remains deliberately narrow: memberships, bookings, tickets, orders, courses/training, submissions, elections and saved items. Profile editing, bank details, contact preferences and self-definition are not exposed.

No per-query terminal commands, no Work-mode requirement, no localhost page requirement, and **no requirement for the user's laptop to be running**.

UCL or Students' Union UCL may occasionally require re-authentication when the saved provider session expires. The preferred hosted-auth lifecycle is local interactive SSO followed by secure transfer of the minimal provider-scoped Playwright storage state to the hosted runtime. A public remote desktop/noVNC login surface should be added only if a locally-issued session cannot be reused from the hosted runtime.

## Provider readiness

Moodle authentication, real course/resource access, document extraction and document retrieval are proven against the real account on the local runtime.

Students' Union UCL interactive authentication, private account-surface discovery, and reusable-session reads for all eight allowed sections are proven against the real account. See [`STUDENT-UNION-INTEGRATION.md`](./STUDENT-UNION-INTEGRATION.md).

ReadingLists@UCL, Primo/Explore and UCL Discovery are implemented but their real-provider acceptance is tracked separately in Issue #26. Transport/hosting work must not duplicate or mask provider-layer deficiencies.

The following are **not yet production-proven** and must remain described as deployment spikes until tested:

- Linux/ARM64 headed Chromium under Xvfb with provider-state acceptance from the hosted IP;
- reuse of locally-issued Moodle/Union storage-state cookies from a cloud IP;
- long-term OCI Always Free availability without artificial keep-alive traffic;
- secure hosted-state upload/revocation lifecycle.

## Definition of done

From an ordinary ChatGPT Chat conversation on the user's Plus account, the user can select/mention UCL Study Connector and ask a natural study question. ChatGPT invokes the connector tools and returns the requested private/public UCL information.

Production acceptance additionally requires:

1. the user's Windows laptop can be fully powered off;
2. Moodle and Students' Union private reads still work;
3. provider credential/session material is not exposed to ChatGPT, Git or logs;
4. document-cache behavior remains within the existing narrow/derived-data policy;
5. the deployed solution has no recurring hosting charge under normal project use;
6. Work/Codex/WebMCP are not required for actual use.
