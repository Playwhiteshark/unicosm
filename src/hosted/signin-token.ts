import crypto from "node:crypto";

export const SIGNIN_PROVIDERS = ["moodle", "union"] as const;
export type SigninProvider = typeof SIGNIN_PROVIDERS[number];

export const SIGNIN_LINK_TTL_MS = 15 * 60_000;

/**
 * Short-lived signed sign-in link tokens.
 *
 * The hosted runtime issues these when a provider session cannot be refreshed
 * silently. The relay only serves the sign-in page and proxies its WebSocket;
 * the runtime alone can mint and verify tokens because only it knows the
 * derived signing key. A token grants one remote sign-in browser for one
 * provider until it expires; it never grants MCP tool access.
 */
export function signinKey(runtimeToken: string): Buffer {
  return crypto.createHmac("sha256", runtimeToken).update("ucl-study-signin-link-v1").digest();
}

export function mintSigninToken(
  key: Buffer,
  provider: SigninProvider,
  now: number = Date.now(),
  ttlMs: number = SIGNIN_LINK_TTL_MS,
  accountId: string | null = null,
): string {
  const payload = Buffer.from(JSON.stringify({
    p: provider,
    e: now + ttlMs,
    n: crypto.randomBytes(9).toString("base64url"),
    // Additional accounts bind each link to their own account ID; the owner
    // runtime leaves it out so existing owner links keep their shape.
    ...(accountId ? { a: accountId } : {}),
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifySigninToken(
  key: Buffer,
  token: string,
  now: number = Date.now(),
  expectedAccountId: string | null = null,
): { provider: SigninProvider; expiresAt: number; nonce: string } | null {
  if (token.length > 512) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;

  const expected = crypto.createHmac("sha256", key).update(payload).digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const provider = record.p;
  const expiresAt = record.e;
  const nonce = record.n;
  if (!SIGNIN_PROVIDERS.includes(provider as SigninProvider)) return null;
  if (typeof expiresAt !== "number" || expiresAt <= now) return null;
  if (typeof nonce !== "string" || nonce.length === 0) return null;
  const bound = typeof record.a === "string" ? record.a : null;
  if (bound !== expectedAccountId) return null;
  return { provider: provider as SigninProvider, expiresAt, nonce };
}

/**
 * The token travels in the URL fragment, which browsers never send to a
 * server, so it does not appear in relay or Cloud Run request logs. The page
 * sends it as the first WebSocket message instead.
 */
export const SIGNIN_PATH_PATTERN = /^\/signin(\/a\/[A-Za-z0-9_-]{22,64})?$/;

export function signinLink(publicRelayOrigin: string, token: string, signinPath = "/signin"): string {
  if (!SIGNIN_PATH_PATTERN.test(signinPath)) throw new Error("Invalid sign-in path.");
  const url = new URL(signinPath, publicRelayOrigin);
  url.hash = `t=${token}`;
  return url.toString();
}
