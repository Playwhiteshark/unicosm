# ChatGPT integration

Unicosm can serve **ordinary ChatGPT Chat** (an installed app/connector) as well as Claude, Codex, Cursor and other MCP clients. The ChatGPT-facing boundary is a public HTTPS MCP endpoint with OAuth, the **relay** in [`relay-worker/`](../relay-worker). Behind it runs the same connector code and tool policy that local assistants use. See [`RUN-MODES.md`](./RUN-MODES.md) for how the connector is attached to the relay.

```text
ChatGPT Chat
  -> public Cloudflare relay (OAuth-protected Streamable HTTP MCP at /mcp)
  -> either: helper on the student's computer or on an always-on machine (outbound WebSocket)
     or:     an always-on `unicosm server` (HTTPS)
     or:     the relay itself (Cloudflare only, no computer)
  -> Moodle / Panopto / Students' Union / timetable / ReadingLists / Primo / LibCal / UCL Discovery / document cache
```

## What the assistant can do

The assistant routes across Moodle, lecture recordings, the student's authenticated Students' Union UCL account, their timetable, reading lists, UCL Explore/Primo, library study spaces, UCL Discovery and the document cache without the student having to know which provider owns an answer. Example requests:

- "What courses can you see on my Moodle?"
- "Is there an announcement about the deadline for this module?"
- "What's on the reading list for this module?"
- "Find library material on visual SLAM."
- "Read the newest document in this Moodle section and explain it."
- "Search the documents you've already read for inverse kinematics."
- "What societies am I a member of?"
- "Where is my next lab?"
- "Is there a free group study room in the Science Library this afternoon?"

For personal Union state the assistant prefers authenticated `union_account_section` results over public Students' Union listings. The Union surface is deliberately narrow: memberships, bookings, tickets, orders, courses/training, submissions, elections and saved items. Profile editing, bank details, contact preferences and self-definition are not exposed.

## Connecting

Direct custom-MCP registration through ChatGPT's developer mode is a development path, not an everyday one. For normal use, deploy the relay (`unicosm setup relay`) and add its `https://<your-relay>/mcp` address as a custom connector/app, then approve it once with your pairing code. Development harnesses (the localhost WebMCP probe, MCP Inspector, direct MCP clients) are for engineering verification only and are not product dependencies.

## Requirements the design keeps

- Provider credentials, cookies and session state are never exposed to ChatGPT, Git or logs.
- Only the reviewed read-only tool allowlist is exposed ([`CLOUDFLARE-RELAY.md`](./CLOUDFLARE-RELAY.md)).
- The document cache stays within its narrow, derived-data policy ([`CACHE.md`](./CACHE.md)).
- If the university asks for a new sign-in, the tool error carries a private, short-lived sign-in link (always-on server) or tells the student which `unicosm signin` command to run.
- With an always-on server or helper, or with the Cloudflare-only relay, assistants keep working while the student's own computer is off. Hosting options are compared in [`HOSTING.md`](./HOSTING.md).

Past design notes for the ChatGPT plugin and its submission are kept in [`history/`](./history/NORMAL-CHAT-PLUGIN-PLAN.md).
