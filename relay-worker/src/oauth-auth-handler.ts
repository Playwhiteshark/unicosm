import {
  AuthorizationError,
  type AuthRequest,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";

import {
  accountForInvitation,
  enabledAccountBySigninHandle,
  enabledAccountByToken,
  type RegistryEnv,
} from "./account-registry.js";
import { EGRESS_CONNECTION_HEADER } from "./egress-client-streams.js";
import { cloudRuntimeConfigured, proxySigninSocket, signinPage, type CloudRuntimeEnv } from "./cloud-runtime.js";
import { constantTimeEqual, pairingPage } from "./oauth-page.js";
import { publicPageResponse } from "./public-pages.js";
import { PI_HTTP_BODY_LIMIT, piShortcutPathAllowed } from "../../src/hosted/pi-shortcut-http.js";
import { REVIEWER_ACCOUNT_ID } from "./reviewer-demo.js";

export type RelayAuthProps = {
  accountId: string;
};

type OAuthEnv = Env & CloudRuntimeEnv & RegistryEnv & {
  OAUTH_PROVIDER: OAuthHelpers;
  OAUTH_KV: KVNamespace;
  OPENAI_APPS_CHALLENGE?: string;
};

export const relayDefaultHandler: ExportedHandler<OAuthEnv> = {
  async fetch(request, env) {
    const url = new URL(request.url);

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

    if (url.pathname.startsWith("/pi/")) {
      return handlePiShortcut(request, env, url);
    }

    if (
      url.pathname === "/egress/agent"
      || url.pathname === "/egress/client"
      || url.pathname === "/admin/agent"
      || url.pathname === "/admin/client"
    ) {
      const channel = url.pathname.startsWith("/admin/") ? "admin" : "egress";
      const role = url.pathname.endsWith("/agent") ? "agent" : "client";
      return handleTunnel(request, env, channel, role);
    }

    if (url.pathname === "/signin" && request.method === "GET") {
      return signinPage();
    }

    if (url.pathname === "/signin/ws") {
      // Owner route: unchanged path, capability must carry no account binding.
      const owner = cloudRuntimeConfigured(env) ? { RUNTIME_URL: env.RUNTIME_URL, RUNTIME_TOKEN: env.RUNTIME_TOKEN } : null;
      return proxySigninSocket(request, owner, null, signinConsumer(env, "owner"));
    }

    const accountSignin = /^\/signin\/a\/([A-Za-z0-9_-]{22,64})(\/ws)?$/.exec(url.pathname);
    if (accountSignin) {
      // Opaque per-account routing handle; unknown/disabled handles look identical to 404.
      const account = enabledAccountBySigninHandle(env, accountSignin[1]!);
      if (!account) return new Response("Not found", { status: 404 });
      if (!accountSignin[2]) {
        return request.method === "GET" ? signinPage(`${url.pathname}/ws`) : new Response("Method not allowed", { status: 405 });
      }
      return proxySigninSocket(
        request,
        { RUNTIME_URL: account.runtimeUrl, RUNTIME_TOKEN: account.runtimeToken },
        account.id,
        signinConsumer(env, account.id),
      );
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
    return Response.redirect(redirectTo, 302);
  },
};

const AUTH_FAILURE_LIMIT = 10;
const AUTH_FAILURE_WINDOW_MS = 15 * 60_000;
const INVITATION_MARKER_MS = 400 * 24 * 60 * 60_000;

function authLedger(env: OAuthEnv) {
  return env.AUTH_LEDGER.get(env.AUTH_LEDGER.idFromName("ledger"));
}

/** Durable single-use consumption of a sign-in capability nonce. */
function signinConsumer(env: OAuthEnv, scope: string) {
  return (nonce: string, expiresAt: number) => authLedger(env).consumeOnce(`signin:${scope}:${nonce}`, expiresAt);
}

async function resolveAuthorizationAccount(form: FormData, env: OAuthEnv): Promise<string | null> {
  const pairingSecret = form.get("pairing_secret");
  if (typeof pairingSecret === "string" && constantTimeEqual(pairingSecret, env.PAIRING_SECRET)) {
    return env.DEV_ACCOUNT_ID;
  }

  // Additional accounts: a single-use, expiring invitation code bound to one
  // account ID in the server-side registry. The grant is bound to that ID
  // here, once; later requests never trust an account ID from the client.
  if (typeof pairingSecret === "string") {
    const invited = await accountForInvitation(env, pairingSecret);
    if (invited) {
      // Atomic in the ledger Durable Object: concurrent submissions of the
      // same code cannot both succeed.
      const usedKey = `enroll:${invited.account.id}:${invited.codeHash}`;
      if (!await authLedger(env).consumeOnce(usedKey, Date.now() + INVITATION_MARKER_MS)) return null;
      return invited.account.id;
    }
  }

  const reviewerUsername = form.get("reviewer_username");
  const reviewerPassword = form.get("reviewer_password");
  if (
    reviewerUsername === REVIEWER_ACCOUNT_ID
    && typeof reviewerPassword === "string"
    && constantTimeEqual(reviewerPassword, env.REVIEWER_PAIRING_SECRET)
  ) {
    return REVIEWER_ACCOUNT_ID;
  }
  return null;
}

async function handleDevice(request: Request, env: OAuthEnv): Promise<Response> {
  if (request.headers.get("Authorization") !== `Bearer ${env.DEVICE_TOKEN}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (request.headers.get("x-ucl-account") !== env.DEV_ACCOUNT_ID) {
    return new Response("Unknown account", { status: 403 });
  }
  const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(env.DEV_ACCOUNT_ID));
  return await stub.fetch(request);
}

async function handlePiShortcut(request: Request, env: OAuthEnv, url: URL): Promise<Response> {
  const path = url.pathname.slice("/pi".length);
  if (!piShortcutPathAllowed(path)) return Response.json({ error: "not found" }, { status: 404 });
  if (request.method !== "GET" && request.method !== "POST") {
    return Response.json(
      { error: "method not allowed" },
      { status: 405, headers: { Allow: "GET, POST", "Cache-Control": "no-store" } },
    );
  }
  const contentLength = request.headers.get("Content-Length");
  if (
    contentLength !== null
    && (!/^(0|[1-9][0-9]*)$/.test(contentLength) || Number(contentLength) > PI_HTTP_BODY_LIMIT)
  ) {
    return Response.json({ error: "request body too large" }, { status: 413 });
  }
  const stub = env.EGRESS_TUNNEL.get(env.EGRESS_TUNNEL.idFromName("admin"));
  return await stub.fetch(request);
}

async function handleTunnel(
  request: Request,
  env: OAuthEnv,
  channel: "egress" | "admin",
  role: "agent" | "client",
): Promise<Response> {
  const expected = (
    channel === "admin"
      ? role === "agent" ? env.ADMIN_AGENT_TOKEN : env.ADMIN_CLIENT_TOKEN
      : role === "agent" ? env.EGRESS_AGENT_TOKEN : env.RUNTIME_TOKEN
  )?.trim();
  if (!expected && !(channel === "egress" && role === "client")) {
    const name = channel === "admin" ? "Admin" : "Egress";
    return new Response(`${name} tunnel is not configured.`, { status: 503 });
  }
  if (!expected && !env.ACCOUNT_REGISTRY) return new Response("Egress tunnel is not configured.", { status: 503 });
  const authorization = request.headers.get("Authorization");
  const given = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";

  // Each runtime authenticates separately; the connection identity forwarded
  // to the tunnel is derived here from the token, never from client headers.
  let connection: string | null = null;
  if (expected && constantTimeEqual(given, expected)) {
    connection = channel === "admin" ? "admin" : role === "client" ? env.DEV_ACCOUNT_ID : null;
  } else if (channel === "egress" && role === "client") {
    connection = enabledAccountByToken(env, given)?.id ?? null;
    if (!connection) return new Response("Unauthorized", { status: 401 });
  } else {
    return new Response("Unauthorized", { status: 401 });
  }

  const headers = new Headers(request.headers);
  headers.delete(EGRESS_CONNECTION_HEADER);
  if (connection) headers.set(EGRESS_CONNECTION_HEADER, connection);
  const forwarded = new Request(request, { headers });
  const stub = env.EGRESS_TUNNEL.get(env.EGRESS_TUNNEL.idFromName(channel === "admin" ? "admin" : "default"));
  return await stub.fetch(forwarded);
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
    return Response.redirect(redirect, 302);
  }
}
