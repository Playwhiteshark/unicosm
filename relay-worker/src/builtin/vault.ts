import { DurableObject } from "cloudflare:workers";

import type { FileRef } from "../../../src/moodle/token-client.js";

/** The university the student picked on the setup page (overrides nothing set in wrangler vars). */
export interface SiteChoice {
  profileId?: string;
  moodleUrl?: string;
  timeZone?: string;
}

export interface MoodleSignin {
  siteUrl: string;
  token: string;
  siteName: string;
  userId: number;
  obtainedAt: string;
  lastCheckedAt?: string;
  /** Set when Moodle rejected the token; cleared by a new sign-in. */
  invalidSince?: string;
}

export interface UnionSignin {
  siteUrl: string;
  cookies: Record<string, string>;
  obtainedAt: string;
  /** When the site's own session cookie says it ends (ISO), if it said. */
  cookieExpiresAt?: string;
  lastCheckedAt?: string;
  invalidSince?: string;
}

export interface PendingMoodle {
  siteUrl: string;
  wwwroot: string;
  passport: string;
  expiresAt: number;
}

export interface PendingUnion {
  siteUrl: string;
  cookies: Record<string, string>;
  expiresAt: number;
  /** The union's registered return address, where the Worker sends the code. */
  callbackUrl?: string;
}

export interface VaultState {
  site?: SiteChoice;
  moodle?: MoodleSignin;
  union?: UnionSignin;
  pendingMoodle?: PendingMoodle;
  pendingUnion?: PendingUnion;
  files?: Array<[string, FileRef]>;
}

type VaultKey = keyof VaultState;
const KEYS: VaultKey[] = ["site", "moodle", "union", "pendingMoodle", "pendingUnion", "files"];

/**
 * One student's sign-ins, kept in their own Cloudflare account: the Moodle app
 * token, the Students' Union session cookies, the university they picked, and
 * short-lived sign-in and file-ID state. Nothing here leaves this Worker except
 * as the credential on requests to the student's own university sites.
 */
export class StudentVault extends DurableObject<Env> {
  async getState(): Promise<VaultState> {
    const values = await this.ctx.storage.get<unknown>(KEYS);
    const state: VaultState = {};
    for (const key of KEYS) {
      const value = values.get(key);
      if (value !== undefined) (state as Record<string, unknown>)[key] = value;
    }
    return state;
  }

  async setValue<K extends VaultKey>(key: K, value: VaultState[K] | null): Promise<void> {
    if (value === null || value === undefined) await this.ctx.storage.delete(key);
    else await this.ctx.storage.put(key, value);
  }

  /** Merge new file IDs, dropping expired ones; keeps at most 500. */
  async rememberFiles(entries: Array<[string, FileRef]>): Promise<void> {
    const now = Date.now();
    const current = (await this.ctx.storage.get<Array<[string, FileRef]>>("files")) ?? [];
    const merged = new Map(current.filter(([, ref]) => ref.expiresAt > now));
    for (const [id, ref] of entries) if (ref.expiresAt > now) merged.set(id, ref);
    await this.ctx.storage.put("files", [...merged.entries()].slice(-500));
  }

  async forgetAll(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

export function vaultFor(env: Env, accountId: string): DurableObjectStub<StudentVault> {
  return env.STUDENT_VAULT.get(env.STUDENT_VAULT.idFromName(accountId));
}

/** The vault's state with its declared types (RPC widens tuple types). */
export async function readVault(vault: DurableObjectStub<StudentVault>): Promise<VaultState> {
  return (await vault.getState()) as unknown as VaultState;
}
