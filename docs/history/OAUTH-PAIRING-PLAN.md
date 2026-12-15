# OAuth pairing plan

OAuth 2.1 is now the live authentication boundary for the public MCP relay. The earlier temporary MCP bearer token has been removed. The outbound device credential remains separate and authenticates only the local companion connection.

Implemented flow:

```text
ChatGPT/plugin
  -> unauthenticated /mcp receives OAuth challenge
  -> protected-resource discovery
  -> authorization-server discovery
  -> dynamic client registration / supported client metadata
  -> PKCE authorization
  -> /authorize pairing page
  -> user enters pairing code
  -> authorization code
  -> access + refresh tokens
  -> authenticated /mcp
  -> paired local companion
```

## Implemented requirements

- Cloudflare Workers OAuth Provider Library handles protocol flows and token storage.
- Workers KV binding is named `OAUTH_KV`.
- canonical production resource is the public HTTPS `/mcp` URL.
- OAuth scope is `mcp:read` only.
- S256 PKCE and refresh-token support are enabled and verified.
- CIMD support plus DCR compatibility are enabled while clients transition.
- OAuth access tokens map to the paired relay account id; provider credentials never enter OAuth state.
- `PAIRING_SECRET` is a Worker secret and is entered only on the authorization page.
- `/device` remains separately authenticated by `DEVICE_TOKEN`.
- raw/binary tools are not exposed.
- all 15 exposed tools advertise the OAuth `mcp:read` security policy in `tools/list` for ChatGPT tool scanning/linking.

## Local verification compatibility

The published `@cloudflare/workers-oauth-provider@0.10.3` validates an explicitly configured `resourceMetadata.authorization_servers` entry as HTTPS-only, even though loopback HTTP is useful for `wrangler dev`. For local loopback requests the relay therefore leaves that field unset and lets the provider derive the authorization-server origin from the local token endpoint. Production HTTPS requests configure the canonical authorization server explicitly.

This exception is only for `localhost` / `127.0.0.1` development because `canonicalRelayOrigin()` maps every non-loopback request to the fixed production HTTPS origin.

## Proven acceptance

Both local `wrangler dev` and the live public Worker have passed the end-to-end OAuth verifier:

1. unauthenticated `/mcp` returns an OAuth challenge;
2. protected-resource and authorization-server metadata are discoverable;
3. a test client dynamically registers and completes S256 PKCE authorization;
4. the pairing page loads, a wrong pairing secret is rejected, and the correct secret approves the request;
5. authorization-code exchange returns an access token and refresh token;
6. the access token lists the exact 15 approved tools and calls `connector_status` through the paired companion;
7. refresh-token exchange returns another usable access token;
8. `connector_status` succeeds again after refresh;
9. the obsolete `MCP_DEV_TOKEN` has been deleted without affecting the OAuth path.

## Remaining protocol hardening

Before public plugin submission, add explicit negative acceptance checks for wrong resource, wrong redirect URI and authorization-code replay. Expiry behavior is provided by the OAuth provider library but should also be covered by a deterministic test where practical.

Plugin-review hardening is tracked separately from transport acceptance: reviewer-safe data/authentication, submission metadata, privacy disclosures and test prompts must not depend on the user's real UCL account or personal laptop session.
