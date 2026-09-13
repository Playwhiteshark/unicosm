# ChatGPT integration

## Goal

Expose the complete UCL Study Connector to ChatGPT as one coherent assistant-facing surface. ChatGPT should route naturally across Moodle, ReadingLists@UCL, UCL Explore/Primo, UCL Discovery and the local document cache without requiring the user to know which provider owns the answer.

The backend remains client-agnostic and read-only. UCL browser/session state and cached teaching material stay on the user's machine.

## Current Plus decision

For the user's current Plus account, the primary personal integration is **ChatGPT Desktop Work + a localhost WebMCP bridge over the existing stdio MCP server**.

The exact architecture, tool exposure policy, local security model, implementation files, commands, tests, manual acceptance and fallback triggers are defined in:

- [`WEBMCP-INTEGRATION-PLAN.md`](./WEBMCP-INTEGRATION-PLAN.md)

The first implementation step is deliberately a tiny capability probe. We must prove that this Plus account/model exposes WebMCP site tools on a local `http://127.0.0.1` page in the ChatGPT Desktop built-in browser before building the full bridge.

## Target personal UX

After first setup:

```powershell
npm run chatgpt:local
```

Then keep one local UCL Study page open in ChatGPT Desktop Work. No terminal command is needed per query.

Representative requests:

- "What courses can you see on my Moodle?"
- "What resources are in Robotics & AI?"
- "Read this Moodle document and explain the important dates."
- "What's on the reading list for this module?"
- "Find UCL Library material on visual SLAM."
- "Search the documents you've already read for inverse kinematics."

## Other delivery paths

These remain fallbacks/secondary paths, not the primary Plus implementation:

- **Secure MCP Tunnel:** direct and clean for account surfaces that permit custom MCP; the existing stdio connector is already suitable.
- **Brave/Chrome-family browser bridge:** temporary fallback if the desktop built-in browser works but WebMCP site tools are unavailable on this account/model.
- **Published Plus-installable plugin:** long-term first-class distribution option using a public HTTPS MCP relay plus an authenticated outbound paired-device connection from the local connector. This requires public infrastructure and plugin review, so it is not personal V1.

## Provider readiness

Moodle authentication, real course/resource access, document extraction and local document retrieval are proven against the real account.

ReadingLists@UCL, Primo/Explore and UCL Discovery are implemented but their real-provider acceptance is tracked separately in Issue #26. ChatGPT transport work must not duplicate or mask provider-layer deficiencies.

## Definition of done

The user asks a normal UCL study question from the supported ChatGPT Plus surface and ChatGPT itself invokes the relevant UCL Study Connector tools. Brave remains the user's normal browser, UCL auth/data remain local, and no per-query copy/paste or verifier commands are required.
