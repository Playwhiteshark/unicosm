import crypto from "node:crypto";

export type RelayOAuthDiscovery = {
  resource: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
};

export type RelayOAuthClient = {
  clientId: string;
  redirectUri: string;
};

export type RelayOAuthTokens = {
  accessToken: string;
  refreshToken?: string;
  scope?: string;
};

export type PendingAuthorization = {
  authorizationUrl: string;
  codeVerifier: string;
  state: string;
};

export async function discoverRelayOAuth(mcpUrl: URL): Promise<RelayOAuthDiscovery> {
  const challengeResponse = await fetch(mcpUrl, { redirect: "manual" });
  if (challengeResponse.status !== 401) {
    throw new Error(`Unauthenticated MCP request returned ${challengeResponse.status}; expected 401.`);
  }

  const challenge = challengeResponse.headers.get("www-authenticate") ?? "";
  const metadataMatch = challenge.match(/resource_metadata="([^"]+)"/i);
  if (!metadataMatch?.[1]) throw new Error("OAuth challenge did not advertise resource_metadata.");

  const protectedResponse = await fetch(metadataMatch[1], { redirect: "manual" });
  assertOk(protectedResponse, "protected-resource metadata");
  const protectedMetadata = await readObject(protectedResponse);
  const resource = stringField(protectedMetadata, "resource");
  const authorizationServers = protectedMetadata.authorization_servers;
  if (!Array.isArray(authorizationServers) || typeof authorizationServers[0] !== "string") {
    throw new Error("Protected-resource metadata did not advertise an authorization server.");
  }

  const issuer = new URL(authorizationServers[0]);
  const authMetadataUrl = new URL("/.well-known/oauth-authorization-server", issuer);
  const authResponse = await fetch(authMetadataUrl, { redirect: "manual" });
  assertOk(authResponse, "authorization-server metadata");
  const authMetadata = await readObject(authResponse);

  const methods = authMetadata.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes("S256")) {
    throw new Error("Authorization server does not advertise PKCE S256 support.");
  }

  return {
    resource,
    authorizationEndpoint: stringField(authMetadata, "authorization_endpoint"),
    tokenEndpoint: stringField(authMetadata, "token_endpoint"),
    registrationEndpoint: stringField(authMetadata, "registration_endpoint"),
  };
}

export async function registerRelayOAuthClient(discovery: RelayOAuthDiscovery): Promise<RelayOAuthClient> {
  const redirectUri = "http://127.0.0.1:53682/callback";
  const response = await fetch(discovery.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Unicosm verifier",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    redirect: "manual",
  });
  if (response.status !== 201) {
    throw new Error(`Dynamic client registration returned ${response.status}; expected 201.`);
  }
  const registration = await readObject(response);
  return { clientId: stringField(registration, "client_id"), redirectUri };
}

export async function createPendingAuthorization(
  discovery: RelayOAuthDiscovery,
  client: RelayOAuthClient,
): Promise<PendingAuthorization> {
  const codeVerifier = base64Url(crypto.randomBytes(48));
  const state = base64Url(crypto.randomBytes(24));
  const challenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const url = new URL(discovery.authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    scope: "mcp:read",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: discovery.resource,
  }).toString();
  return { authorizationUrl: url.toString(), codeVerifier, state };
}

export async function openPairingPage(pending: PendingAuthorization): Promise<void> {
  const response = await fetch(pending.authorizationUrl, { redirect: "manual" });
  if (response.status !== 200) {
    throw new Error(`Pairing page returned ${response.status}; expected 200.`);
  }
  const text = await response.text();
  // Relays deployed before the rename still say "Connect UCL Study Connector".
  if (!text.includes("Connect Unicosm") && !text.includes("Connect UCL Study Connector")) {
    throw new Error("Authorization response did not contain the expected pairing page.");
  }
}

export async function submitPairing(
  pending: PendingAuthorization,
  pairingSecret: string,
): Promise<URL> {
  const response = await fetch(pending.authorizationUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pairing_secret: pairingSecret }),
    redirect: "manual",
  });
  // Since 0.7.2 the Worker answers with a "Returning to ..." page that refreshes to the callback;
  // older relays redirected with 302.
  let location: string | null = null;
  if (response.status === 302) {
    location = response.headers.get("location");
  } else if (response.status === 200) {
    const refresh = (await response.text()).match(/<meta http-equiv="refresh" content="0;url=([^"]+)">/);
    location = refresh?.[1] ? refresh[1].replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : null;
  } else {
    throw new Error(`Pairing approval returned ${response.status}; expected 200 or 302.`);
  }
  if (!location) throw new Error("Pairing approval did not return the callback address.");
  const callback = new URL(location);
  if (callback.searchParams.get("state") !== pending.state) {
    throw new Error("OAuth callback state did not match the verifier state.");
  }
  if (!callback.searchParams.get("code")) throw new Error("OAuth callback did not contain an authorization code.");
  return callback;
}

export async function assertWrongPairingRejected(
  pending: PendingAuthorization,
): Promise<void> {
  const response = await fetch(pending.authorizationUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pairing_secret: "definitely-not-the-pairing-secret" }),
    redirect: "manual",
  });
  if (response.status !== 401) {
    throw new Error(`Wrong pairing code returned ${response.status}; expected 401.`);
  }
}

export async function exchangeAuthorizationCode(
  discovery: RelayOAuthDiscovery,
  client: RelayOAuthClient,
  pending: PendingAuthorization,
  callback: URL,
): Promise<RelayOAuthTokens> {
  const code = callback.searchParams.get("code");
  if (!code) throw new Error("Authorization code is missing.");
  const response = await fetch(discovery.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      code_verifier: pending.codeVerifier,
      resource: discovery.resource,
    }),
  });
  assertOk(response, "authorization-code exchange");
  return parseTokens(await readObject(response));
}

export async function refreshRelayOAuthToken(
  discovery: RelayOAuthDiscovery,
  client: RelayOAuthClient,
  refreshToken: string,
): Promise<RelayOAuthTokens> {
  const response = await fetch(discovery.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: client.clientId,
      resource: discovery.resource,
    }),
  });
  assertOk(response, "refresh-token exchange");
  return parseTokens(await readObject(response));
}

function parseTokens(value: Record<string, unknown>): RelayOAuthTokens {
  const accessToken = stringField(value, "access_token");
  const refreshToken = typeof value.refresh_token === "string" ? value.refresh_token : undefined;
  const scope = typeof value.scope === "string" ? value.scope : undefined;
  return { accessToken, ...(refreshToken ? { refreshToken } : {}), ...(scope ? { scope } : {}) };
}

function base64Url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

function assertOk(response: Response, operation: string): void {
  if (!response.ok) throw new Error(`${operation} returned HTTP ${response.status}.`);
}

async function readObject(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("OAuth endpoint returned a non-object JSON response.");
  }
  return value as Record<string, unknown>;
}

function stringField(value: Record<string, unknown>, name: string): string {
  const field = value[name];
  if (typeof field !== "string" || !field) throw new Error(`OAuth response is missing ${name}.`);
  return field;
}
