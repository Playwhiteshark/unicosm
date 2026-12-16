/**
 * Private access to the setup and sign-in pages. A page is opened either with
 * the pairing code (the student set it when deploying) or with a short-lived
 * link that a tool error hands to the assistant. Both become a signed cookie.
 * The key derives from PAIRING_SECRET, so rotating that secret revokes every
 * link and cookie.
 */
const LABEL = "unicosm-setup-access-v1";
export const ACCESS_COOKIE = "unicosm_setup";
export const LINK_TTL_MS = 2 * 60 * 60 * 1000;
export const COOKIE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(`${LABEL}:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function b64url(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(value: string): Uint8Array {
  const s = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export async function mintAccess(secret: string, accountId: string, ttlMs: number): Promise<string> {
  const exp = Date.now() + ttlMs;
  const sig = await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(`${accountId}|${exp}`));
  return `${exp}.${b64url(sig)}`;
}

export async function verifyAccess(secret: string, accountId: string, value: string | null | undefined): Promise<boolean> {
  if (!value) return false;
  const match = /^(\d{10,16})\.([A-Za-z0-9_-]{20,})$/.exec(value);
  if (!match) return false;
  const exp = Number(match[1]);
  if (!(exp > Date.now())) return false;
  try {
    return await crypto.subtle.verify("HMAC", await key(secret), fromB64url(match[2]!) as BufferSource, new TextEncoder().encode(`${accountId}|${exp}`));
  } catch {
    return false;
  }
}

export async function setupLink(origin: string, secret: string, accountId: string): Promise<string> {
  return `${origin}/setup?k=${await mintAccess(secret, accountId, LINK_TTL_MS)}`;
}

/** Constant-time comparison for the pairing code. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
