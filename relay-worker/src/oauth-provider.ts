import { OAuthError, OAuthProvider } from "@cloudflare/workers-oauth-provider";

import { relayDefaultHandler } from "./oauth-auth-handler.js";
import { accountStillAuthorized } from "./relay-accounts.js";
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
      resource_name: "UCL Study Connector",
    },
    clientIdMetadataDocumentEnabled: true,
    // Refreshing a grant re-checks that its account is still enabled, so a
    // disabled account cannot keep minting access tokens.
    tokenExchangeCallback: (options) => {
      if (env && !accountStillAuthorized(env, options.props?.accountId)) {
        throw new OAuthError("invalid_grant", { description: "This connection is no longer authorized." });
      }
    },
  });
}
