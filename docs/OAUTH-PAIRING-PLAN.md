# OAuth pairing plan

The public MCP relay currently uses temporary bearer tokens only for transport acceptance. Production ChatGPT integration will replace the MCP-side development bearer token with OAuth 2.1 while retaining the outbound device credential for the local companion.

Target flow:

```text
ChatGPT/plugin
  -> unauthenticated /mcp receives OAuth challenge
  -> OAuth discovery
  -> /authorize pairing page
  -> user enters pairing code from local companion
  -> authorization code + PKCE
  -> access/refresh tokens
  -> authenticated /mcp
  -> paired local companion
```

Implementation requirements:

- Cloudflare Workers OAuth Provider Library for protocol handling and token storage.
- Workers KV binding named `OAUTH_KV`.
- canonical resource URL for the public `/mcp` endpoint.
- `mcp:read` only.
- PKCE and refresh-token support.
- CIMD support plus DCR compatibility while clients transition.
- OAuth access tokens map to a paired account id; provider credentials never enter OAuth state.
- pairing secret is supplied as a Worker secret and entered only on the authorization page.
- `/device` remains separately authenticated by the companion credential.
- no raw/binary tools are exposed.

Acceptance before plugin submission:

1. unauthenticated `/mcp` returns a standards-compliant OAuth challenge;
2. protected-resource and authorization-server metadata are discoverable;
3. a test client registers/discovers, completes PKCE authorization using the pairing page, and obtains access + refresh tokens;
4. access token lists the exact 15 approved tools and calls `connector_status` through the paired companion;
5. refreshed token can repeat the call;
6. invalid pairing code, wrong resource, wrong redirect and expired/reused authorization codes fail closed.
