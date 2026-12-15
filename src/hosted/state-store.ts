import fs from "node:fs/promises";
import path from "node:path";
import { dataPath } from "../paths.js";

/**
 * Hosted browser authentication state.
 *
 * This is a Playwright storage state that can include Moodle, Students' Union
 * and Microsoft identity-provider cookies. It is credential-equivalent: whoever
 * holds it can act as the student on those sites until the cookies expire.
 * It is stored only in the runtime's private Cloud Storage object (or a local
 * file for development), never in Git, logs, relay storage or MCP output.
 */
export type StoredCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
};

export type StoredOrigin = {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
};

export type HostedBrowserState = {
  cookies: StoredCookie[];
  origins: StoredOrigin[];
};

export const EMPTY_STATE: HostedBrowserState = { cookies: [], origins: [] };

const MAX_STATE_BYTES = 2 * 1024 * 1024;

export interface StateStore {
  readonly label: string;
  load(): Promise<HostedBrowserState>;
  save(state: HostedBrowserState): Promise<void>;
}

export function parseHostedState(text: string): HostedBrowserState {
  if (Buffer.byteLength(text, "utf8") > MAX_STATE_BYTES) {
    throw new Error("Hosted browser state exceeds the size limit.");
  }
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null) throw new Error("Hosted browser state must be an object.");
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.cookies) || !Array.isArray(record.origins)) {
    throw new Error("Hosted browser state must contain cookies and origins arrays.");
  }
  for (const cookie of record.cookies) {
    if (typeof cookie !== "object" || cookie === null) throw new Error("Invalid cookie entry.");
    const c = cookie as Record<string, unknown>;
    if (typeof c.name !== "string" || typeof c.value !== "string" || typeof c.domain !== "string") {
      throw new Error("Invalid cookie entry.");
    }
  }
  return { cookies: record.cookies as StoredCookie[], origins: record.origins as StoredOrigin[] };
}

/**
 * Merge a newer browser state over an older one. Cookies are keyed by
 * name/domain/path; origins by origin. Expired cookies are dropped.
 */
export function mergeHostedState(
  base: HostedBrowserState,
  update: HostedBrowserState,
  nowSeconds: number = Date.now() / 1000,
): HostedBrowserState {
  const key = (cookie: StoredCookie) => `${cookie.name}\u0000${cookie.domain.replace(/^\./, "")}\u0000${cookie.path}`;
  const cookies = new Map<string, StoredCookie>();
  for (const cookie of [...base.cookies, ...update.cookies]) cookies.set(key(cookie), cookie);
  const origins = new Map<string, StoredOrigin>();
  for (const origin of [...base.origins, ...update.origins]) origins.set(origin.origin, origin);
  return {
    cookies: [...cookies.values()].filter((cookie) => cookie.expires === -1 || cookie.expires > nowSeconds),
    origins: [...origins.values()],
  };
}

/** Replace every cookie for the given hosts, keeping other providers' cookies. */
export function replaceHostCookies(
  base: HostedBrowserState,
  update: HostedBrowserState,
  hosts: readonly string[],
): HostedBrowserState {
  const applies = (domain: string) => {
    const normalized = domain.replace(/^\./, "").toLowerCase();
    return hosts.some((host) => host === normalized || host.endsWith(`.${normalized}`) || normalized.endsWith(`.${host}`));
  };
  return mergeHostedState(
    { cookies: base.cookies.filter((cookie) => !applies(cookie.domain)), origins: base.origins },
    update,
  );
}

export function describeHostedState(state: HostedBrowserState): { cookieCount: number; domains: string[] } {
  const domains = new Set(state.cookies.map((cookie) => cookie.domain.replace(/^\./, "")));
  return { cookieCount: state.cookies.length, domains: [...domains].sort() };
}

export class FileStateStore implements StateStore {
  readonly label = "local-file";
  constructor(private readonly filePath: string) {}

  async load(): Promise<HostedBrowserState> {
    try {
      return parseHostedState(await fs.readFile(this.filePath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...EMPTY_STATE };
      throw error;
    }
  }

  async save(state: HostedBrowserState): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
    await fs.rename(temporary, this.filePath);
  }
}

/**
 * Google Cloud Storage object owned by the Cloud Run service account.
 * Authentication uses the metadata server, so no key file exists anywhere.
 */
export class GcsStateStore implements StateStore {
  readonly label = "gcs";

  constructor(
    private readonly bucket: string,
    private readonly objectName: string = "browser-state.json",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket)) throw new Error("Invalid Cloud Storage bucket name.");
  }

  async load(): Promise<HostedBrowserState> {
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(this.objectName)}?alt=media`;
    const response = await this.fetchImpl(url, { headers: await this.authHeaders() });
    if (response.status === 404) return { ...EMPTY_STATE };
    if (!response.ok) throw new Error(`Cloud Storage state read failed with HTTP ${response.status}.`);
    return parseHostedState(await response.text());
  }

  async save(state: HostedBrowserState): Promise<void> {
    const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&name=${encodeURIComponent(this.objectName)}`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: { ...await this.authHeaders(), "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: JSON.stringify(state),
    });
    if (!response.ok) throw new Error(`Cloud Storage state write failed with HTTP ${response.status}.`);
  }

  private async authHeaders(): Promise<Record<string, string>> {
    const response = await this.fetchImpl(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      { headers: { "Metadata-Flavor": "Google" } },
    );
    if (!response.ok) throw new Error(`Metadata token request failed with HTTP ${response.status}.`);
    const body = await response.json() as { access_token?: unknown };
    if (typeof body.access_token !== "string") throw new Error("Metadata token response had no access token.");
    return { Authorization: `Bearer ${body.access_token}` };
  }
}

export function stateStoreFromEnv(env: NodeJS.ProcessEnv = process.env): StateStore {
  const bucket = env.UCL_HOSTED_STATE_BUCKET?.trim();
  if (bucket) return new GcsStateStore(bucket, env.UCL_HOSTED_STATE_OBJECT?.trim() || "browser-state.json");
  return new FileStateStore(path.resolve(env.UCL_HOSTED_STATE_FILE?.trim() || dataPath("hosted-browser-state.json")));
}
