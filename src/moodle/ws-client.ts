/**
 * Read-only client for Moodle's mobile web service (`moodle_mobile_app`), the
 * API the official Moodle app uses. The token it needs comes from the app SSO
 * launch flow (`unicosm signin moodle`), see docs/AUTH.md.
 *
 * The token is a full-account key: the same service can submit work, post and
 * message. This client only ever calls functions on READ_ONLY_FUNCTIONS, and it
 * names itself honestly in its User-Agent. It never imitates the Moodle app or
 * a browser to get past a site's bot protection.
 */

export const WS_USER_AGENT = "Unicosm/0.1 (personal study assistant)";

export const READ_ONLY_FUNCTIONS = [
  "core_webservice_get_site_info",
  "core_enrol_get_users_courses",
  "core_course_get_contents",
  "core_course_check_updates",
  "core_completion_get_activities_completion_status",
  "core_calendar_get_action_events_by_timesort",
  "gradereport_user_get_grade_items",
  "mod_assign_get_assignments",
  "mod_quiz_get_quizzes_by_courses",
  "mod_quiz_get_user_attempts",
  "mod_quiz_get_user_best_grade",
  "mod_forum_get_forums_by_courses",
  "mod_forum_get_forum_discussions",
] as const;

export type ReadOnlyFunction = (typeof READ_ONLY_FUNCTIONS)[number];
const ALLOWED = new Set<string>(READ_ONLY_FUNCTIONS);

export class MoodleWsError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "MoodleWsError";
  }
}

export interface WsFile {
  bytes: Buffer;
  mimeType: string;
  filename: string;
}

export interface MoodleWsClientOptions {
  siteUrl: string;
  token: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  maxDownloadBytes?: number;
}

export function encodeParams(params: Record<string, unknown>): URLSearchParams {
  const out = new URLSearchParams();
  const add = (key: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((item, i) => add(`${key}[${i}]`, item));
    else if (typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) add(`${key}[${k}]`, v);
    } else if (typeof value === "boolean") out.append(key, value ? "1" : "0");
    else out.append(key, String(value));
  };
  for (const [k, v] of Object.entries(params)) add(k, v);
  return out;
}

export class MoodleWsClient {
  readonly siteUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeoutMs: number;
  private readonly maxDownloadBytes: number;
  /** Requests sent so far, retries included (the Cloudflare Worker counts each one against its per-call limit). */
  requestsSent = 0;

  constructor(options: MoodleWsClientOptions) {
    this.siteUrl = options.siteUrl.replace(/\/+$/, "");
    if (!/^[A-Za-z0-9]+$/.test(options.token)) throw new MoodleWsError("The Moodle app token is malformed.", "no_token");
    this.token = options.token;
    // Wrapped so fetch is never called as a method of this client (Cloudflare Workers reject that).
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.maxDownloadBytes = options.maxDownloadBytes ?? 50 * 1024 * 1024;
  }

  async call<T = unknown>(wsfunction: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!ALLOWED.has(wsfunction)) {
      throw new MoodleWsError(`Refusing to call ${wsfunction}: it is not on the connector's read-only allowlist.`, "not_allowed");
    }
    const body = encodeParams({ ...params, wstoken: this.token, wsfunction, moodlewsrestformat: "json" });
    const response = await this.request(`${this.siteUrl}/webservice/rest/server.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw httpError(response.status, text);
    }
    if (!response.ok) throw httpError(response.status, text);
    if (json && typeof json === "object" && !Array.isArray(json) && "exception" in json) {
      const e = json as { errorcode?: string; message?: string };
      throw wsException(e.errorcode ?? "unknown", e.message ?? "Moodle returned an error.");
    }
    return json as T;
  }

  /** Download a pluginfile URL that Moodle listed. Only this site's file endpoints are accepted. */
  async download(fileUrl: string): Promise<WsFile> {
    const url = this.tokenFileUrl(fileUrl);
    const response = await this.request(url.toString(), { method: "GET" });
    if (!response.ok) throw httpError(response.status, await response.text().catch(() => ""));
    const mimeType = (response.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase();
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > this.maxDownloadBytes) throw tooLarge(this.maxDownloadBytes);
    const bytes = await readCapped(response, this.maxDownloadBytes);
    if (mimeType === "application/json" && bytes.byteLength < 4096) {
      try {
        const j = JSON.parse(bytes.toString("utf8")) as { errorcode?: string; error?: string; message?: string; exception?: string };
        if (j.errorcode || j.exception || j.error) throw wsException(j.errorcode ?? "file_error", j.message ?? j.error ?? "Moodle refused the file.");
      } catch (error) {
        if (error instanceof MoodleWsError) throw error;
      }
    }
    return { bytes, mimeType, filename: filenameFrom(response.headers.get("content-disposition"), url) };
  }

  tokenFileUrl(fileUrl: string): URL {
    let url: URL;
    try {
      url = new URL(fileUrl, `${this.siteUrl}/`);
    } catch {
      throw new MoodleWsError("Not a valid Moodle file URL.", "bad_file_url");
    }
    const site = new URL(this.siteUrl);
    const sitePath = site.pathname.replace(/\/$/, "");
    const rest = url.pathname.slice(sitePath.length);
    if (url.origin !== site.origin || !url.pathname.startsWith(sitePath) || !/^\/(webservice\/)?pluginfile\.php\//.test(rest)) {
      throw new MoodleWsError("Only Moodle file links (pluginfile.php) on the configured site can be fetched.", "bad_file_url");
    }
    url.pathname = `${sitePath}/webservice/pluginfile.php/${rest.replace(/^\/(webservice\/)?pluginfile\.php\//, "")}`;
    url.searchParams.delete("token");
    url.searchParams.set("token", this.token);
    return url;
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("User-Agent", WS_USER_AGENT);
    headers.set("Accept", "application/json, */*");
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      this.requestsSent += 1;
      try {
        response = await this.fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(this.timeoutMs), redirect: "follow" });
      } catch (error) {
        const name = (error as Error).name;
        if (name === "TimeoutError" || name === "AbortError") {
          throw new MoodleWsError(`Moodle did not answer within ${this.timeoutMs / 1000} s.`, "timeout");
        }
        throw new MoodleWsError(`Could not reach Moodle: ${(error as Error).message}`, "network");
      }
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        await response.text().catch(() => "");
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      return response;
    }
  }
}

export const MOODLE_APP_TOKEN_EXPIRED =
  "Moodle rejected the connector's Moodle app token (expired or reset). Run `unicosm signin moodle` to sign in again.";

function wsException(code: string, message: string): MoodleWsError {
  if (code === "invalidtoken" || (code === "accessexception" && /token/i.test(message))) {
    return new MoodleWsError(MOODLE_APP_TOKEN_EXPIRED, "invalid_token");
  }
  if (code === "servicenotavailable" || code === "enablewsdescription") {
    return new MoodleWsError("This Moodle site does not allow the Moodle app web service for this account.", code);
  }
  return new MoodleWsError(`${message} (${code})`, code);
}

function httpError(status: number, body: string): MoodleWsError {
  if (/Just a moment|cf-challenge|challenge-platform/i.test(body)) {
    return new MoodleWsError(`Moodle's Cloudflare browser check answered HTTP ${status} instead of Moodle. Retry in a minute.`, "bot_protection");
  }
  return new MoodleWsError(`Moodle answered HTTP ${status}.`, `http_${status}`);
}

function tooLarge(max: number): MoodleWsError {
  return new MoodleWsError(`Selected Moodle file exceeds the ${max / 1024 / 1024} MB raw download limit.`, "too_large");
}

async function readCapped(response: Response, max: number): Promise<Buffer> {
  if (!response.body) return Buffer.from(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw tooLarge(max);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function filenameFrom(disposition: string | null, url: URL): string {
  const cd = disposition ?? "";
  const star = cd.match(/filename\*=(?:UTF-8'')?([^;]+)/i);
  if (star?.[1]) return safeDecode(star[1].replace(/"/g, ""));
  const plain = cd.match(/filename="?([^";]+)"?/i);
  if (plain?.[1]) return plain[1];
  const last = url.pathname.split("/").filter(Boolean).pop();
  return last ? safeDecode(last) : "file";
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
