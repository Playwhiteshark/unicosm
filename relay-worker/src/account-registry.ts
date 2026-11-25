/**
 * Server-controlled registry of additional (non-owner) student accounts.
 *
 * The registry is one Worker secret, ACCOUNT_REGISTRY, holding JSON:
 *
 *   { "version": 1, "accounts": [ {
 *       "id": "second-student",                       // opaque, lowercase
 *       "enabled": true,
 *       "runtimeUrl": "https://ucl-rt-second-student-....run.app",
 *       "runtimeToken": "<48+ random chars>",     // that runtime's own token
 *       "signinHandle": "<opaque random handle>", // /signin/a/<handle>
 *       "invitation": { "sha256": "<hex>", "expiresAt": 1767225600000 }
 *   } ] }
 *
 * It is written only by tools/relay-accounts.ts from a gitignored local file;
 * it never lives in KV, wrangler.jsonc or Git. The owner account keeps its
 * original variables (DEV_ACCOUNT_ID, RUNTIME_URL, RUNTIME_TOKEN,
 * PAIRING_SECRET) and is never described here, so a registry mistake cannot
 * touch the owner. Any validation failure discards the whole registry: every
 * additional account then fails closed and there is no fallback to the owner.
 */

export type RelayAccountInvitation = { sha256: string; expiresAt: number };

export type RelayAccount = {
  id: string;
  enabled: boolean;
  runtimeUrl: string;
  runtimeToken: string;
  signinHandle: string;
  invitation?: RelayAccountInvitation;
};

export type RegistryEnv = {
  ACCOUNT_REGISTRY?: string;
  DEV_ACCOUNT_ID: string;
  RUNTIME_TOKEN?: string;
};

export const ACCOUNT_ID_PATTERN = /^[a-z][a-z0-9-]{2,15}$/;
export const SIGNIN_HANDLE_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
const RESERVED_IDS = new Set(["admin", "default", "owner", "local_account", "reviewer", "reviewer_demo"]);

export class AccountRegistryError extends Error {}

export function approvedRuntimeOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:"
    && url.username === ""
    && url.password === ""
    && url.port === ""
    && (url.pathname === "/" || url.pathname === "")
    && url.search === ""
    && url.hash === ""
    && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.run\.app$/.test(url.hostname);
}

export function parseAccountRegistry(
  raw: string | undefined,
  reserved: { ownerId: string; ownerRuntimeToken?: string | undefined; reviewerId?: string },
): RelayAccount[] {
  if (raw === undefined || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AccountRegistryError("registry is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null) throw new AccountRegistryError("registry must be an object");
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.accounts)) throw new AccountRegistryError("unsupported registry version");
  if (record.accounts.length > 32) throw new AccountRegistryError("too many accounts");

  const ids = new Set<string>();
  const tokens = new Set<string>();
  const handles = new Set<string>();
  const ownerToken = reserved.ownerRuntimeToken?.trim();
  const accounts: RelayAccount[] = [];
  for (const entry of record.accounts) {
    if (typeof entry !== "object" || entry === null) throw new AccountRegistryError("account must be an object");
    const account = entry as Record<string, unknown>;
    const { id, enabled, runtimeUrl, runtimeToken, signinHandle, invitation } = account;
    if (typeof id !== "string" || !ACCOUNT_ID_PATTERN.test(id)) throw new AccountRegistryError("invalid account id");
    if (RESERVED_IDS.has(id) || id === reserved.ownerId || id === reserved.reviewerId) {
      throw new AccountRegistryError("account id is reserved");
    }
    if (typeof enabled !== "boolean") throw new AccountRegistryError("enabled must be boolean");
    if (typeof runtimeUrl !== "string" || !approvedRuntimeOrigin(runtimeUrl)) {
      throw new AccountRegistryError("runtimeUrl must be an https Cloud Run origin");
    }
    if (typeof runtimeToken !== "string" || runtimeToken.trim().length < 32 || runtimeToken.trim() !== runtimeToken) {
      throw new AccountRegistryError("runtimeToken must be 32+ characters");
    }
    if (ownerToken && runtimeToken === ownerToken) throw new AccountRegistryError("runtimeToken reuses the owner token");
    if (typeof signinHandle !== "string" || !SIGNIN_HANDLE_PATTERN.test(signinHandle)) {
      throw new AccountRegistryError("invalid signinHandle");
    }
    if (ids.has(id) || tokens.has(runtimeToken) || handles.has(signinHandle)) {
      throw new AccountRegistryError("duplicate account id, token or handle");
    }
    let parsedInvitation: RelayAccountInvitation | undefined;
    if (invitation !== undefined && invitation !== null) {
      if (typeof invitation !== "object") throw new AccountRegistryError("invalid invitation");
      const { sha256, expiresAt } = invitation as Record<string, unknown>;
      if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) throw new AccountRegistryError("invalid invitation hash");
      if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) throw new AccountRegistryError("invalid invitation expiry");
      parsedInvitation = { sha256, expiresAt };
    }
    ids.add(id);
    tokens.add(runtimeToken);
    handles.add(signinHandle);
    accounts.push({
      id,
      enabled,
      runtimeUrl: new URL(runtimeUrl).origin,
      runtimeToken,
      signinHandle,
      ...(parsedInvitation ? { invitation: parsedInvitation } : {}),
    });
  }
  return accounts;
}

let cache: { raw: string | undefined; ownerId: string; ownerToken: string | undefined; accounts: RelayAccount[] } | undefined;

/** Parsed registry for this isolate; invalid configuration yields no accounts. */
export function registryAccounts(env: RegistryEnv, reviewerId?: string): RelayAccount[] {
  const ownerToken = env.RUNTIME_TOKEN?.trim();
  if (cache && cache.raw === env.ACCOUNT_REGISTRY && cache.ownerId === env.DEV_ACCOUNT_ID && cache.ownerToken === ownerToken) {
    return cache.accounts;
  }
  let accounts: RelayAccount[];
  try {
    accounts = parseAccountRegistry(env.ACCOUNT_REGISTRY, {
      ownerId: env.DEV_ACCOUNT_ID,
      ownerRuntimeToken: ownerToken,
      ...(reviewerId ? { reviewerId } : {}),
    });
  } catch (error) {
    // Generic, secret-free log line; the registry content is never printed.
    console.error(`Account registry rejected: ${error instanceof AccountRegistryError ? error.message : "invalid"}.`);
    accounts = [];
  }
  cache = { raw: env.ACCOUNT_REGISTRY, ownerId: env.DEV_ACCOUNT_ID, ownerToken, accounts };
  return accounts;
}

export function enabledAccount(env: RegistryEnv, accountId: string): RelayAccount | null {
  return registryAccounts(env).find((account) => account.enabled && account.id === accountId) ?? null;
}

export function enabledAccountByToken(env: RegistryEnv, token: string): RelayAccount | null {
  if (!token) return null;
  let match: RelayAccount | null = null;
  for (const account of registryAccounts(env)) {
    // Compare against every entry so timing does not reveal which one matched.
    if (timingSafeStringEqual(token, account.runtimeToken) && account.enabled) match = account;
  }
  return match;
}

export function enabledAccountBySigninHandle(env: RegistryEnv, handle: string): RelayAccount | null {
  if (!SIGNIN_HANDLE_PATTERN.test(handle)) return null;
  return registryAccounts(env).find((account) => account.enabled && account.signinHandle === handle) ?? null;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Find the enabled account whose unexpired invitation matches this code. */
export async function accountForInvitation(
  env: RegistryEnv,
  code: string,
  now: number = Date.now(),
): Promise<{ account: RelayAccount; codeHash: string } | null> {
  const trimmed = code.trim();
  if (trimmed.length < 20 || trimmed.length > 200) return null;
  const codeHash = await sha256Hex(trimmed);
  let match: RelayAccount | null = null;
  for (const account of registryAccounts(env)) {
    const invitation = account.invitation;
    if (!invitation) continue;
    if (timingSafeStringEqual(codeHash, invitation.sha256) && account.enabled && invitation.expiresAt > now) match = account;
  }
  return match ? { account: match, codeHash } : null;
}

export function timingSafeStringEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  const length = Math.max(a.length, b.length);
  let mismatch = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) mismatch |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return mismatch === 0;
}
