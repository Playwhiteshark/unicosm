import {
  AuthorizationError,
  type AuthRequest,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";

import { proxySigninSocket, signinPage, type CloudRuntimeEnv } from "./cloud-runtime.js";
import { constantTimeEqual, pairingPage } from "./oauth-page.js";
import { publicPageResponse } from "./public-pages.js";
import { PI_HTTP_BODY_LIMIT, piShortcutPathAllowed } from "../../src/hosted/pi-shortcut-http.js";
import { REVIEWER_ACCOUNT_ID } from "./reviewer-demo.js";

export type RelayAuthProps = {
  accountId: string;
};

type OAuthEnv = Env & CloudRuntimeEnv & {
  OAUTH_PROVIDER: OAuthHelpers;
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
      return proxySigninSocket(request, env);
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

    const form = await request.formData();
    const accountId = resolveAuthorizationAccount(form, env);
    if (!accountId) {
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

function resolveAuthorizationAccount(form: FormData, env: OAuthEnv): string | null {
  const pairingSecret = form.get("pairing_secret");
  if (typeof pairingSecret === "string" && constantTimeEqual(pairingSecret, env.PAIRING_SECRET)) {
    return env.DEV_ACCOUNT_ID;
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
  if (!expected) {
    const name = channel === "admin" ? "Admin" : "Egress";
    return new Response(`${name} tunnel is not configured.`, { status: 503 });
  }
  const authorization = request.headers.get("Authorization");
  const given = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
  if (!constantTimeEqual(given, expected)) return new Response("Unauthorized", { status: 401 });
  const stub = env.EGRESS_TUNNEL.get(env.EGRESS_TUNNEL.idFromName(channel === "admin" ? "admin" : "default"));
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
    return Response.redirect(redirect, 302);
  }
}
