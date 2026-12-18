import { handleSetup } from "./builtin/pages.js";
import {
  AuthorizationError,
  type AuthRequest,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";

import { constantTimeEqual, continuePage, pairingPage } from "./oauth-page.js";
import { canonicalRelayOrigin } from "./oauth-provider.js";
import { publicPageResponse } from "./public-pages.js";
import { REVIEWER_ACCOUNT_ID } from "./reviewer-demo.js";

export type RelayAuthProps = {
  accountId: string;
};

type OAuthEnv = Env & {
  OAUTH_PROVIDER: OAuthHelpers;
  OAUTH_KV: KVNamespace;
  OPENAI_APPS_CHALLENGE?: string;
};

export const relayDefaultHandler: ExportedHandler<OAuthEnv> = {
  async fetch(request, env) {
    const url = new URL(request.url);

    const setup = await handleSetup(request, env as unknown as Parameters<typeof handleSetup>[1], canonicalRelayOrigin(request, env));
    if (setup) return setup;

    const publicPage = publicPageResponse(url.pathname, env);
    if (publicPage) return publicPage;

    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, service: "ucl-study-connector-relay" }, {
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (url.pathname === "/device") {
      return handleDevice(request, env);
    }

    if (url.pathname !== "/authorize") {
      return new Response("Not found", { status: 404 });
    }

    const parsed = await parseAuthRequest(request, env.OAUTH_PROVIDER);
    if (parsed instanceof Response) return parsed;

    const client = await env.OAUTH_PROVIDER.lookupClient(parsed.clientId);
    if (!client) return new Response("Unknown OAuth client", { status: 400 });
    const clientName = client.clientName ?? "MCP client";

    if (request.method === "GET") {
      return pairingPage(clientName, undefined, true);
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
    }

    const ledger = authLedger(env);
    const limiterKey = `authfail:${request.headers.get("CF-Connecting-IP") ?? "unknown"}`;
    if (await ledger.failures(limiterKey) >= AUTH_FAILURE_LIMIT) {
      return pairingPage(clientName, "Too many attempts. Try again later.", true);
    }

    const form = await request.formData();
    const accountId = await resolveAuthorizationAccount(form, env);
    if (!accountId) {
      await ledger.recordFailure(limiterKey, AUTH_FAILURE_WINDOW_MS);
      return pairingPage(clientName, "Credentials were not accepted.", true);
    }

    const scope = parsed.scope.filter((value) => value === "mcp:read");
    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request: parsed,
      userId: accountId,
      metadata: { clientName },
      scope,
      props: { accountId },
    });
    // Not a redirect: see continuePage().
    return continuePage(redirectTo, clientName);
  },
};

const AUTH_FAILURE_LIMIT = 10;
const AUTH_FAILURE_WINDOW_MS = 15 * 60_000;

function authLedger(env: OAuthEnv) {
  return env.AUTH_LEDGER.get(env.AUTH_LEDGER.idFromName("ledger"));
}

/** A secret counts only when it is set to something non-trivial; an unset one never matches. */
function isSet(secret: string | undefined): secret is string {
  return typeof secret === "string" && secret.length >= 8;
}

async function resolveAuthorizationAccount(form: FormData, env: OAuthEnv): Promise<string | null> {
  const pairingSecret = form.get("pairing_secret");
  if (typeof pairingSecret === "string" && isSet(env.PAIRING_SECRET) && constantTimeEqual(pairingSecret, env.PAIRING_SECRET)) {
    return env.DEV_ACCOUNT_ID;
  }

  const reviewerUsername = form.get("reviewer_username");
  const reviewerPassword = form.get("reviewer_password");
  if (
    reviewerUsername === REVIEWER_ACCOUNT_ID
    && typeof reviewerPassword === "string"
    && isSet(env.REVIEWER_PAIRING_SECRET)
    && constantTimeEqual(reviewerPassword, env.REVIEWER_PAIRING_SECRET)
  ) {
    return REVIEWER_ACCOUNT_ID;
  }
  return null;
}

async function handleDevice(request: Request, env: OAuthEnv): Promise<Response> {
  // No DEVICE_TOKEN (a Worker deployed for phone-only use) means no computer helper can connect.
  if (!isSet(env.DEVICE_TOKEN) || request.headers.get("Authorization") !== `Bearer ${env.DEVICE_TOKEN}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (request.headers.get("x-ucl-account") !== env.DEV_ACCOUNT_ID) {
    return new Response("Unknown account", { status: 403 });
  }
  const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(env.DEV_ACCOUNT_ID));
  return await stub.fetch(request);
}

async function parseAuthRequest(request: Request, oauth: OAuthHelpers): Promise<AuthRequest | Response> {
  try {
    return await oauth.parseAuthRequest(request);
  } catch (error) {
    if (!(error instanceof AuthorizationError)) throw error;
    if (!error.redirectUri) {
      return new Response(error.description, { status: 400 });
    }
    const redirect = new URL(error.redirectUri);
    redirect.searchParams.set("error", error.code);
    redirect.searchParams.set("error_description", error.description);
    if (error.state) redirect.searchParams.set("state", error.state);
    if (error.issuer) redirect.searchParams.set("iss", error.issuer);
    // A redirect after the pairing form would be held to its form-action; see continuePage().
    return request.method === "POST" ? continuePage(redirect) : Response.redirect(redirect, 302);
  }
}
