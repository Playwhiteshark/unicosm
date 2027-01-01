import { DurableObject } from "cloudflare:workers";

import type { FileRef } from "../../../src/moodle/token-client.js";
import type { TimetableCache, TimetableFeed } from "../../../src/timetable/service.js";
import { noticeDue, type ShownNotice, type Update } from "../../../src/updates.js";
import { clearDocuments, documentStatus, searchDocuments, storeDocument, type CachedDocumentInput } from "./documents.js";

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

/** The student's own Panopto API client and its OAuth tokens (recordings in the Worker). */
export interface PanoptoSignin {
  siteUrl: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  accessToken?: string;
  accessExpiresAt?: number;
  obtainedAt: string;
  lastRefreshedAt?: string;
  invalidSince?: string;
}

export interface PendingPanopto {
  siteUrl: string;
  clientId: string;
  clientSecret: string;
  state: string;
  expiresAt: number;
}

export interface VaultState {
  site?: SiteChoice;
  moodle?: MoodleSignin;
  union?: UnionSignin;
  pendingMoodle?: PendingMoodle;
  pendingUnion?: PendingUnion;
  files?: Array<[string, FileRef]>;
  /** Private calendar links for the timetable module (see src/timetable). */
  timetable?: TimetableFeed[];
  panopto?: PanoptoSignin;
  pendingPanopto?: PendingPanopto;
  /** Moodle course ID to its Panopto folder, found by name. */
  panoptoFolders?: Record<string, { folderId: string; name: string; at: number }>;
}

export interface FoundUpdate extends Update {
  foundFor: string;
}

type VaultKey = keyof VaultState;
const KEYS: VaultKey[] = ["site", "moodle", "union", "pendingMoodle", "pendingUnion", "files", "timetable", "panopto", "pendingPanopto", "panoptoFolders"];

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
    if (key === "moodle") {
      // Another Moodle account or site: what the last one read (files, cached documents, recordings folders) isn't this one's.
      const before = await this.ctx.storage.get<MoodleSignin>("moodle");
      const after = value as MoodleSignin | null;
      if (before && (!after || after.siteUrl !== before.siteUrl || after.userId !== before.userId)) await this.forgetReading();
    }
    if (value === null || value === undefined) await this.ctx.storage.delete(key);
    else await this.ctx.storage.put(key, value);
  }

  /** Drop the document cache, file IDs and Panopto folder matches (sign-ins stay). */
  async forgetReading(): Promise<void> {
    clearDocuments(this.ctx.storage.sql);
    await this.ctx.storage.delete(["files", "panoptoFolders"]);
  }

  /** Merge new file IDs, dropping expired ones; keeps at most 500. */
  async rememberFiles(entries: Array<[string, FileRef]>): Promise<void> {
    const now = Date.now();
    const current = (await this.ctx.storage.get<Array<[string, FileRef]>>("files")) ?? [];
    const merged = new Map(current.filter(([, ref]) => ref.expiresAt > now));
    for (const [id, ref] of entries) if (ref.expiresAt > now) merged.set(id, ref);
    await this.ctx.storage.put("files", [...merged.entries()].slice(-500));
  }

  async rememberPanoptoFolder(courseId: number, folder: { folderId: string; name: string }): Promise<void> {
    const folders = (await this.ctx.storage.get<Record<string, { folderId: string; name: string; at: number }>>("panoptoFolders")) ?? {};
    folders[String(courseId)] = { ...folder, at: Date.now() };
    await this.ctx.storage.put("panoptoFolders", folders);
  }

  /** The parsed timetable (kept apart from getState so ordinary calls don't load it). */
  async timetableCache(): Promise<TimetableCache | undefined> {
    return await this.ctx.storage.get<TimetableCache>("timetableCache");
  }

  async setTimetableCache(cache: TimetableCache | null): Promise<void> {
    if (cache) await this.ctx.storage.put("timetableCache", cache);
    else await this.ctx.storage.delete("timetableCache");
  }

  /** What the daily check found: the release to update to, and the version it was found for. */
  async setUpdate(update: FoundUpdate | null): Promise<void> {
    if (update) await this.ctx.storage.put("update", update);
    else await this.ctx.storage.delete("update");
  }

  /** The update to mention in this answer, if one is due; asking counts as having mentioned it. */
  async takeUpdateNotice(current: string, now = Date.now()): Promise<Update | null> {
    const values = await this.ctx.storage.get<unknown>(["update", "updateShown"]);
    const update = values.get("update") as FoundUpdate | undefined;
    if (!update || update.foundFor !== current || !noticeDue(values.get("updateShown") as ShownNotice | undefined, update, now)) return null;
    await this.ctx.storage.put("updateShown", { version: update.version, at: now } satisfies ShownNotice);
    return update;
  }

  /** Keep the text of a file the student read, for document_search (see documents.ts). */
  async cacheDocument(doc: CachedDocumentInput): Promise<void> {
    storeDocument(this.ctx.storage.sql, doc);
  }

  async documentCacheStatus() {
    return documentStatus(this.ctx.storage.sql);
  }

  async searchDocuments(query: string, options: { limit?: number; courseId?: number; provider?: string }) {
    return searchDocuments(this.ctx.storage.sql, query, options);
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
