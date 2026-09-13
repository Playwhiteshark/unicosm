# ChatGPT integration

## Goal

Expose the complete UCL Study Connector to ChatGPT as one custom MCP app. ChatGPT should not integrate separately with Moodle, ReadingLists, UCL Explore or UCL Discovery; provider routing remains inside UCL Study Connector.

## Preferred architecture

```text
ChatGPT
  -> custom MCP app
  -> OpenAI Secure MCP Tunnel
  -> tunnel-client on the user's Windows machine
  -> existing UCL Study Connector stdio MCP process
     -> Moodle browser-session transport
     -> ReadingLists@UCL / Talis
     -> UCL Explore / Primo
     -> UCL Discovery
     -> local extracted-document cache/search
```

The official OpenAI tunnel client supports a local stdio MCP command directly, so no extra HTTP transport is required solely for ChatGPT connectivity.

All UCL browser/session state and cached teaching material remain on the user's machine. The OpenAI tunnel relays MCP requests without requiring a public inbound endpoint for the connector.

## Local tunnel profile

Use the official Secure MCP Tunnel client's stdio profile. The downstream command should run the built connector directly, for example:

```text
node C:\Users\<user>\CODING STUFF\UCL-Study-Connector\dist\index.js
```

A typical tunnel-client setup uses:

```text
tunnel-client init --sample sample_mcp_stdio_local --profile ucl-study --tunnel-id <tunnel-id> --mcp-command "node <absolute-path-to-dist/index.js>"
tunnel-client doctor --profile ucl-study --explain
tunnel-client run --profile ucl-study
```

Only one active tunnel-client instance should use a given tunnel ID when the tunnel launches the MCP server via stdio.

The tunnel ID and OpenAI Platform runtime API key are local operator credentials and must not be committed.

## ChatGPT app registration

While the tunnel client is healthy, create/enable one custom MCP app in ChatGPT and point it at the OpenAI-hosted tunnel endpoint for that tunnel. Scan the UCL Study Connector tools and keep the app read-only.

The app should expose the complete connector tool surface, including Moodle, local document search, ReadingLists, Primo/Explore and Discovery tools.

No Apps SDK UI is required for the first version. A plain custom MCP app is enough for ChatGPT to select and call the connector tools. Apps SDK UI can be added later only if it improves the study workflow.

## Product availability

OpenAI currently documents custom MCP connection in Developer Mode for Pro read/fetch use, with full MCP support on Business and Enterprise/Edu. Plus is not currently listed for custom MCP connection. This is a ChatGPT product-access constraint, not a connector architecture constraint.

If the ChatGPT account cannot yet create a custom MCP app, the same Secure MCP Tunnel can still be exercised through other supported OpenAI MCP clients (for example the Responses API or Codex) to validate the transport. Final acceptance remains a normal ChatGPT conversation once the account exposes custom MCP access.

## Definition of done

From a normal ChatGPT conversation, the user can select/mention UCL Study Connector and ask a study question without running a per-query terminal command. ChatGPT itself can choose and invoke the appropriate connector tools, including fresh Moodle access and public UCL library/reading-list providers.
