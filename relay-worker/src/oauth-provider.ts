import { OAuthError, OAuthProvider } from "@cloudflare/workers-oauth-provider";

import { grantStillAuthorized } from "./grant-route.js";
import { relayDefaultHandler } from "./oauth-auth-handler.js";
import type { RelayEnv } from "./relay-env.js";

export type RequiredFetchHandler = ExportedHandler<RelayEnv> & {
  fetch: NonNullable<ExportedHandler<RelayEnv>["fetch"]>;
};

/**
 * The relay's public origin for OAuth metadata. RELAY_PUBLIC_ORIGIN (a
 * wrangler var) pins it when the worker has more than one hostname; otherwise
 * the hostname Cloudflare routed the request to is the origin.
 */
export function canonicalRelayOrigin(request: Request, env?: { RELAY_PUBLIC_ORIGIN?: string }): string {
  const url = new URL(request.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
    return url.origin;
  }
  const pinned = env?.RELAY_PUBLIC_ORIGIN?.trim();
  return pinned ? pinned.replace(/\/+$/, "") : `https://${url.host}`;
}

export function createRelayOAuthProvider(
  request: Request,
  apiHandler: RequiredFetchHandler,
  env?: RelayEnv,
): OAuthProvider<RelayEnv> {
  const origin = canonicalRelayOrigin(request, env);
  const resource = `${origin}/mcp`;
  const authorizationServers = new URL(origin).protocol === "https:"
    ? { authorization_servers: [origin] }
    : {};

  return new OAuthProvider<RelayEnv>({
    apiRoute: "/mcp",
    apiHandler,
    defaultHandler: relayDefaultHandler as unknown as RequiredFetchHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: `${origin}/oauth/register`,
    scopesSupported: ["mcp:read"],
    resourceMetadata: {
      resource,
      ...authorizationServers,
      scopes_supported: ["mcp:read"],
      bearer_methods_supported: ["header"],
      resource_name: "Unicosm",
    },
    clientIdMetadataDocumentEnabled: true,
    // Refreshing a grant re-checks that it belongs to the owner or the
    // reviewer demo, so a grant for any other account cannot keep minting
    // access tokens.
    tokenExchangeCallback: (options) => {
      if (env && !grantStillAuthorized(env, options.props?.accountId)) {
        throw new OAuthError("invalid_grant", { description: "This connection is no longer authorized." });
      }
    },
  });
}
