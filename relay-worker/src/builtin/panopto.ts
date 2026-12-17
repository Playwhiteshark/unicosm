import { isPanoptoId, srtToTranscript, type RecordingSummary } from "../../../src/moodle/panopto.js";
import type { ToolText } from "./moodle.js";
import type { PanoptoSignin, PendingPanopto, StudentVault } from "./vault.js";

/**
 * Lecture recordings in the Worker, through Panopto's own API. The student
 * makes a Panopto "API client" for their own account once (Panopto lets each
 * user do this), pastes its ID and secret on the setup page, and signs in on
 * Panopto's page; Panopto sends them straight back to the Worker, which keeps
 * a refresh token in the StudentVault. Read-only: folder and session lookups
 * and caption downloads, nothing else.
 */

const SCOPES = "openid api offline_access";
const UA = "Unicosm (personal study assistant)";
const FOLDER_TTL_MS = 7 * 86_400_000;

export const panoptoCallbackPath = "/setup/recordings/callback";

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function startPanoptoSignin(siteUrl: string, origin: string, clientId: string, clientSecret: string): { pending: PendingPanopto; authorizeUrl: string } {
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const authorize = new URL(`${siteUrl}/Panopto/oauth2/connect/authorize`);
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("redirect_uri", `${origin}${panoptoCallbackPath}`);
  authorize.searchParams.set("scope", SCOPES);
  authorize.searchParams.set("state", state);
  // No PKCE: Panopto refuses the code exchange for a "Server-side Web
  // Application" client when a code_verifier is sent (checked on UCL's site,
  // Dec 2026). The client secret plus a one-time state protect the exchange.
  return { pending: { siteUrl, clientId, clientSecret, state, expiresAt: Date.now() + 15 * 60_000 }, authorizeUrl: authorize.toString() };
}

interface TokenResponse { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string }

async function tokenRequest(siteUrl: string, body: Record<string, string>): Promise<TokenResponse> {
  const response = await fetch(`${siteUrl}/Panopto/oauth2/connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": UA },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !json.access_token) {
    const error = new Error(`Panopto refused the sign-in (${json.error ?? `HTTP ${response.status}`}${json.error_description ? `: ${json.error_description}` : ""}).`);
    if (json.error) (error as Error & { code?: string }).code = json.error;
    throw error;
  }
  return json;
}

export async function finishPanoptoSignin(pending: PendingPanopto, origin: string, code: string): Promise<PanoptoSignin> {
  const tokens = await tokenRequest(pending.siteUrl, {
    grant_type: "authorization_code",
    code,
    redirect_uri: `${origin}${panoptoCallbackPath}`,
    client_id: pending.clientId,
    client_secret: pending.clientSecret,
  });
  if (!tokens.refresh_token) throw new Error("Panopto didn't give a refresh token. In the API client, check the type is \"Server-side Web Application\".");
  return {
    siteUrl: pending.siteUrl,
    clientId: pending.clientId,
    clientSecret: pending.clientSecret,
    refreshToken: tokens.refresh_token,
    accessToken: tokens.access_token!,
    accessExpiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000 - 60_000,
    obtainedAt: new Date().toISOString(),
  };
}

/** A fresh access token; saves rotated refresh tokens. Marks the sign-in ended when Panopto refuses the refresh token. */
export async function accessToken(vault: DurableObjectStub<StudentVault>, signin: PanoptoSignin, force = false): Promise<{ token: string; signin: PanoptoSignin }> {
  if (!force && signin.accessToken && (signin.accessExpiresAt ?? 0) > Date.now()) return { token: signin.accessToken, signin };
  try {
    const tokens = await tokenRequest(signin.siteUrl, { grant_type: "refresh_token", refresh_token: signin.refreshToken, client_id: signin.clientId, client_secret: signin.clientSecret });
    const updated: PanoptoSignin = {
      ...signin,
      accessToken: tokens.access_token!,
      accessExpiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000 - 60_000,
      refreshToken: tokens.refresh_token ?? signin.refreshToken,
      lastRefreshedAt: new Date().toISOString(),
    };
    await vault.setValue("panopto", updated);
    return { token: updated.accessToken!, signin: updated };
  } catch (error) {
    if ((error as Error & { code?: string }).code === "invalid_grant" || (error as Error & { code?: string }).code === "invalid_client") {
      await vault.setValue("panopto", { ...signin, invalidSince: new Date().toISOString() });
    }
    throw error;
  }
}

async function api<T>(siteUrl: string, token: string, path: string): Promise<T> {
  const response = await fetch(`${siteUrl}/Panopto/api/v1${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json", "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (response.status === 401) throw Object.assign(new Error("Panopto didn't accept the sign-in."), { code: "unauthorized" });
  if (!response.ok) throw new Error(`Panopto answered HTTP ${response.status} for ${path.split("?")[0]}`);
  return (await response.json()) as T;
}

interface ApiFolder { Id: string; Name: string; ParentFolder?: { Name?: string } | null }
interface ApiSession { Id: string; Name: string; StartTime?: string; Duration?: number; Urls?: { ViewerUrl?: string } }

/** How well a Panopto folder name matches a Moodle course; 0 means not this course. */
export function folderScore(folderName: string, course: { fullname: string; shortname: string }): number {
  const name = folderName.toLowerCase().replace(/\s+/g, " ").trim();
  const full = course.fullname.toLowerCase().replace(/\s+/g, " ").trim();
  const short = course.shortname.toLowerCase().trim();
  if (name === full) return 100;
  if (name.includes(short) || (short.length > 3 && name === short)) return 90;
  if (full.includes(name) && name.length > 12) return 70;
  const code = /\b([a-z]{3,5}\d{3,5})\b/.exec(short)?.[1] ?? /\b([a-z]{3,5}\d{3,5})\b/.exec(full)?.[1];
  if (!code || !name.includes(code)) return 0;
  const year = /\b(\d{2}[/-]\d{2})\b/.exec(full)?.[1] ?? /\b(\d{2}[/-]\d{2})\b/.exec(short)?.[1];
  const sameYear = year ? name.includes(year.replace("-", "/")) || name.includes(year.replace("/", "-")) : false;
  return sameYear ? 60 : 30;
}

export interface PanoptoContext {
  vault: DurableObjectStub<StudentVault>;
  signin: PanoptoSignin;
  course: { id: number; fullname: string; shortname: string };
  cachedFolder?: { folderId: string; name: string; at: number } | undefined;
}

async function withToken<T>(ctx: PanoptoContext, work: (token: string) => Promise<T>): Promise<T> {
  let { token, signin } = await accessToken(ctx.vault, ctx.signin);
  ctx.signin = signin;
  try {
    return await work(token);
  } catch (error) {
    if ((error as Error & { code?: string }).code !== "unauthorized") throw error;
    ({ token, signin } = await accessToken(ctx.vault, ctx.signin, true));
    ctx.signin = signin;
    return await work(token);
  }
}

async function courseFolder(ctx: PanoptoContext, token: string): Promise<{ folderId: string; name: string }> {
  if (ctx.cachedFolder && Date.now() - ctx.cachedFolder.at < FOLDER_TTL_MS) return ctx.cachedFolder;
  const code = /\b([A-Za-z]{3,5}\d{3,5})\b/.exec(ctx.course.shortname)?.[1] ?? /\b([A-Za-z]{3,5}\d{3,5})\b/.exec(ctx.course.fullname)?.[1];
  const queries = [...new Set([code, ctx.course.shortname, ctx.course.fullname].filter((q): q is string => Boolean(q)))];
  let best: { folder: ApiFolder; score: number } | undefined;
  for (const query of queries) {
    const page = await api<{ Results?: ApiFolder[] }>(ctx.signin.siteUrl, token, `/folders/search?searchQuery=${encodeURIComponent(query)}&pageNumber=0`);
    for (const folder of page.Results ?? []) {
      const score = folderScore(folder.Name, ctx.course);
      if (score > (best?.score ?? 0)) best = { folder, score };
    }
    if ((best?.score ?? 0) >= 90) break;
  }
  if (!best || !isPanoptoId(best.folder.Id)) {
    throw new Error(`Couldn't find a Panopto folder for ${ctx.course.fullname}. It may have no recordings yet, or its folder has a different name in Panopto.`);
  }
  const found = { folderId: best.folder.Id.toLowerCase(), name: best.folder.Name };
  await ctx.vault.rememberPanoptoFolder(ctx.course.id, found);
  return found;
}

async function listRecordings(ctx: PanoptoContext, token: string) {
  const folder = await courseFolder(ctx, token);
  // Panopto's REST API doesn't say whether captions exist, so hasCaptions is left out.
  const recordings: Array<Omit<RecordingSummary, "hasCaptions"> & { viewerUrl?: string }> = [];
  // Workers Free allows 50 outside requests per call: read at most 6 pages (150 recordings, newest first).
  let more = false;
  for (let pageNumber = 0; pageNumber < 6; pageNumber += 1) {
    const page = await api<{ Results?: ApiSession[] }>(ctx.signin.siteUrl, token, `/folders/${folder.folderId}/sessions?pageNumber=${pageNumber}&sortField=CreatedDate&sortOrder=Desc`);
    const rows = page.Results ?? [];
    for (const row of rows) {
      if (!isPanoptoId(row.Id)) continue;
      recordings.push({
        recordingId: row.Id.toLowerCase(),
        title: row.Name || "Untitled recording",
        ...(row.StartTime ? { recordedAt: new Date(row.StartTime).toISOString() } : {}),
        ...(typeof row.Duration === "number" ? { durationMinutes: Math.round(row.Duration / 60) } : {}),
        ...(row.Urls?.ViewerUrl ? { viewerUrl: row.Urls.ViewerUrl } : {}),
      });
    }
    if (rows.length < 25) break;
    if (pageNumber === 5) more = true;
  }
  recordings.sort((a, b) => (b.recordedAt ?? "").localeCompare(a.recordedAt ?? ""));
  return { folder, recordings, more };
}

/** Panopto's caption download still uses its web cookie; the API swaps the bearer token for one. */
async function captionsCookie(siteUrl: string, token: string): Promise<string> {
  const response = await fetch(`${siteUrl}/Panopto/api/v1/auth/legacyLogin`, { headers: { authorization: `Bearer ${token}`, "user-agent": UA }, redirect: "manual", signal: AbortSignal.timeout(20_000) });
  if (response.status === 401) throw Object.assign(new Error("Panopto didn't accept the sign-in."), { code: "unauthorized" });
  const cookies = response.headers.getSetCookie().map((line) => line.split(";")[0]!.trim()).filter(Boolean);
  if (!cookies.some((pair) => /ASPXAUTH/i.test(pair))) throw new Error(`Panopto didn't open a caption session (HTTP ${response.status}).`);
  return cookies.join("; ");
}

async function fetchCaptions(siteUrl: string, cookie: string, recordingId: string): Promise<string> {
  for (const language of [null, 0]) {
    const url = new URL(`${siteUrl}/Panopto/Pages/Transcription/GenerateSRT.ashx`);
    url.searchParams.set("id", recordingId);
    if (language !== null) url.searchParams.set("language", String(language));
    const response = await fetch(url, { headers: { cookie, "user-agent": UA }, signal: AbortSignal.timeout(25_000) });
    if (!response.ok) continue;
    const text = await response.text();
    if (text.trim() && text.includes("-->")) return text;
  }
  return "";
}

export async function runRecordingsTool(ctx: PanoptoContext, tool: string, args: Record<string, unknown>): Promise<ToolText> {
  try {
    if (tool === "moodle_recordings") {
      const { folder, recordings, more } = await withToken(ctx, (token) => listRecordings(ctx, token));
      return { ok: true, text: JSON.stringify({
        courseId: ctx.course.id,
        panoptoFolder: folder.name,
        recordingCount: recordings.length,
        ...(more ? { olderNotListed: "Only the newest 150 recordings in this folder are listed (a Cloudflare Worker limit); older ones exist. Unicosm on a computer lists them all." } : {}),
        recordings,
        note: "Use moodle_recording_transcript with a recordingId to read a recording's captions. Captions are Panopto's automatic transcription and may contain errors.",
      }, null, 2) };
    }
    const recordingId = String(args.recordingId ?? "").toLowerCase();
    if (!isPanoptoId(recordingId)) return { ok: false, error: "recordingId must be a recording ID returned by moodle_recordings." };
    const maxChars = typeof args.maxChars === "number" ? args.maxChars : 150_000;
    return await withToken(ctx, async (token) => {
      const { recordings } = await listRecordings(ctx, token);
      const recording = recordings.find((r) => r.recordingId === recordingId);
      if (!recording) return { ok: false, error: "That recording is not in this course's Panopto folder. Call moodle_recordings again." } satisfies ToolText;
      const srt = await fetchCaptions(ctx.signin.siteUrl, await captionsCookie(ctx.signin.siteUrl, token), recordingId);
      const { text, cueCount } = srtToTranscript(srt);
      if (!text) return { ok: true, text: JSON.stringify({ courseId: ctx.course.id, recording, transcript: "", truncated: false, note: "Panopto returned no caption text for this recording." }, null, 2) } satisfies ToolText;
      const truncated = text.length > maxChars;
      const transcript = truncated ? `${text.slice(0, maxChars)}\n[truncated]` : text;
      await ctx.vault.cacheDocument({
        sourceKey: `moodle:course:${ctx.course.id}:recording:${recordingId}`,
        title: `Transcript: ${recording.title}`, mimeType: "text/plain", courseId: ctx.course.id,
        truncated, text: text.slice(0, maxChars),
      }).catch(() => undefined);
      return { ok: true, text: JSON.stringify({ courseId: ctx.course.id, recording, cueCount, truncated, transcript, note: "Automatic Panopto captions; speaker labels and wording may be inaccurate." }, null, 2) } satisfies ToolText;
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Daily: refresh the token so it stays in use, and notice a revoked client early. */
export async function keepPanoptoAlive(vault: DurableObjectStub<StudentVault>, signin: PanoptoSignin): Promise<void> {
  await accessToken(vault, signin, true).catch(() => undefined);
}
