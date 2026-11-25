import { OAuthError, OAuthProvider } from "@cloudflare/workers-oauth-provider";

import { relayDefaultHandler } from "./oauth-auth-handler.js";
import { accountStillAuthorized } from "./relay-accounts.js";
import type { RelayEnv } from "./relay-env.js";

const PRODUCTION_ORIGIN = "https://your-relay.your-account.workers.dev";

export type RequiredFetchHandler = ExportedHandler<RelayEnv> & {
  fetch: NonNullable<ExportedHandler<RelayEnv>["fetch"]>;
};

export function canonicalRelayOrigin(request: Request): string {
  const url = new URL(request.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
    return url.origin;
  }
  return PRODUCTION_ORIGIN;
}

export function createRelayOAuthProvider(
  request: Request,
  apiHandler: RequiredFetchHandler,
  env?: RelayEnv,
): OAuthProvider<RelayEnv> {
  const origin = canonicalRelayOrigin(request);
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
