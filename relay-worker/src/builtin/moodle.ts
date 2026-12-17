import { parseLaunchValue, signatureMatches } from "../../../src/auth/moodle-app-token-parse.js";
import { changesSince } from "../../../src/moodle/changes.js";
import { TokenMoodleClient } from "../../../src/moodle/token-client.js";
import { MoodleWsClient, MoodleWsError, WS_USER_AGENT } from "../../../src/moodle/ws-client.js";
import { htmlToText } from "./html.js";
import type { WorkerProfile } from "./profiles.js";
import type { MoodleSignin, PendingMoodle, StudentVault, VaultState } from "./vault.js";

export interface MoodlePublicConfig {
  wwwroot?: string;
  sitename?: string;
  launchurl?: string;
  typeoflogin?: number;
  enablewebservices?: number;
  enablemobilewebservice?: number;
  showloginform?: number;
  identityproviders?: Array<{ name?: string }>;
  tool_mobile_androidappid?: string;
}

/** Moodle's public, no-sign-in mobile configuration, or undefined if the site hides it. */
export async function moodlePublicConfig(siteUrl: string): Promise<MoodlePublicConfig | undefined> {
  try {
    const response = await fetch(`${siteUrl}/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": WS_USER_AGENT, Accept: "application/json" },
      body: JSON.stringify([{ index: 0, methodname: "tool_mobile_get_public_config", args: {} }]),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return undefined;
    const json = (await response.json()) as Array<{ error?: boolean; data?: MoodlePublicConfig }>;
    return json?.[0]?.error === false ? json[0].data : undefined;
  } catch {
    return undefined;
  }
}

/** Normalise what a student types ("intranet.uni.edu", "https://moodle.x/login/index.php") to a site address. */
export function normaliseMoodleAddress(input: string): string {
  let value = input.trim();
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  const url = new URL(value);
  if (url.protocol !== "https:") url.protocol = "https:";
  let path = url.pathname.replace(/\/(login\/index\.php|my\/?|course\/view\.php|index\.php)$/i, "").replace(/\/+$/, "");
  if (path === "/") path = "";
  return `${url.origin}${path}`;
}

export function launchUrl(config: MoodlePublicConfig | undefined, siteUrl: string, passport: string): string {
  const base = config?.launchurl ?? `${siteUrl}/admin/tool/mobile/launch.php`;
  const url = new URL(base);
  url.searchParams.set("service", "moodle_mobile_app");
  url.searchParams.set("passport", passport);
  url.searchParams.set("urlscheme", "moodlemobile");
  // Always show the page with the "open the app" link instead of redirecting.
  url.searchParams.set("confirmed", "1");
  return url.toString();
}

/** Finish a sign-in from the pasted "open the app" link (any URL scheme, so branded apps work). */
export function tokenFromLink(pending: PendingMoodle, pasted: string): string {
  const value = pasted.trim();
  if (/^https?:\/\//i.test(value)) {
    throw new Error("That is a web address. Copy the link behind the button that opens the app (it starts with something like moodlemobile://), not the page address.");
  }
  const parsed = parseLaunchValue(value);
  if ("signature" in parsed && !signatureMatches(parsed.signature, pending.wwwroot, pending.passport)) {
    throw new Error("That link answers a different sign-in. Start again from the sign-in button on this page and paste the new link.");
  }
  return parsed.token;
}

/** Moodle's official app token endpoint, for sites whose app signs in with a username and password form. */
export async function tokenFromPassword(siteUrl: string, username: string, password: string): Promise<string> {
  const response = await fetch(`${siteUrl}/login/token.php`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": WS_USER_AGENT, Accept: "application/json" },
    body: new URLSearchParams({ username, password, service: "moodle_mobile_app" }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let json: { token?: string; error?: string; errorcode?: string };
  try {
    json = JSON.parse(text) as typeof json;
  } catch {
    throw new Error(`Moodle answered HTTP ${response.status} instead of a sign-in result. This site may not allow password sign-in for the app; use the link option.`);
  }
  if (!json.token) throw new Error(json.error ? `Moodle said: ${json.error}` : "Moodle did not return a token.");
  return json.token;
}

export async function verifyMoodleToken(siteUrl: string, token: string): Promise<MoodleSignin> {
  const info = await new MoodleWsClient({ siteUrl, token }).call<{ sitename: string; userid: number }>("core_webservice_get_site_info");
  return { siteUrl, token, siteName: info.sitename, userId: info.userid, obtainedAt: new Date().toISOString(), lastCheckedAt: new Date().toISOString() };
}

export type ToolText = { ok: true; text: string } | { ok: false; error: string };

export interface MoodleContext {
  profile: WorkerProfile;
  state: VaultState;
  vault: DurableObjectStub<StudentVault>;
  ai?: Ai;
  signinHint: () => Promise<string>;
}

const json = (value: unknown): ToolText => ({ ok: true, text: JSON.stringify(value, null, 2) });
const MAX_DOCUMENT_CHARS = 150_000;

export async function runMoodleTool(ctx: MoodleContext, tool: string, args: Record<string, unknown>): Promise<ToolText> {
  const signin = ctx.state.moodle;
  if (!signin || signin.invalidSince || signin.siteUrl !== ctx.profile.moodleUrl) {
    const why = !signin ? "Moodle isn't signed in yet." : signin.invalidSince ? "Moodle no longer accepts the saved sign-in (it expired or was reset)." : "The saved Moodle sign-in is for a different Moodle site.";
    return { ok: false, error: `${why} ${await ctx.signinHint()}` };
  }
  const client = new TokenMoodleClient(new MoodleWsClient({ siteUrl: signin.siteUrl, token: signin.token, timeoutMs: 25_000, maxDownloadBytes: 25 * 1024 * 1024 }), {
    timeZone: ctx.profile.timeZone ?? "UTC",
    // Workers Free: 50 outside requests per call, and each quiz takes a few.
    maxQuizzesPerCall: 10,
    // Two requests for the course list, then one per course: stay under Workers Free's 50.
    maxCoursesPerSearch: 40,
    // Every Moodle request in the call, retries and the course list included (Workers Free allows 50 outside requests).
    maxRequestsForChanges: 40,
  });
  try {
    switch (tool) {
      case "moodle_status":
        return json({ ...(await client.status()), runtime: "cloudflare-worker", signedInSince: signin.obtainedAt, recordings: ctx.state.panopto && !ctx.state.panopto.invalidSince ? "connected (Panopto)" : ctx.profile.panoptoUrl ? "not connected (optional; see /setup)" : "need the computer helper for this university" });
      case "moodle_courses":
        return json(await client.courses());
      case "moodle_course_outline":
        return json(await client.outline(args.courseId as number));
      case "moodle_find_activity":
        return json(await client.findActivity(args as { query: string; courseIds?: number[]; modnames?: string[]; limit: number }));
      case "moodle_announcements":
        return json(await client.announcements(args.courseId as number, { sinceDays: (args.sinceDays as number) ?? 14, limit: (args.limit as number) ?? 5 }));
      case "moodle_changes":
        return json(await client.changes({
          sinceMs: changesSince({ since: args.since as string | undefined, sinceDays: args.sinceDays as number | undefined }, Date.now(), ctx.profile.timeZone ?? "UTC"),
          courseIds: args.courseIds as number[] | undefined,
          limit: (args.limit as number) ?? 60,
        }));
      case "moodle_course_grades":
        return json(await client.courseGrades(args.courseId as number));
      case "moodle_quiz_results":
        return json(await client.quizResults(args.courseId as number, args.quizIds as number[] | undefined));
      case "moodle_resources": {
        const value = await client.resources(args.courseId as number);
        await ctx.vault.rememberFiles(client.exportFileRefs());
        return json(value);
      }
      case "moodle_read_resource":
        client.importFileRefs(ctx.state.files ?? []);
        return await readResource(ctx, client, String(args.fileId), (args.format as string) ?? "markdown");
      default:
        return { ok: false, error: `${tool} is not handled by the Worker.` };
    }
  } catch (error) {
    if (error instanceof MoodleWsError && error.code === "invalid_token") {
      await ctx.vault.setValue("moodle", { ...signin, invalidSince: new Date().toISOString() });
      return { ok: false, error: `Moodle no longer accepts the saved sign-in (it expired or was reset). ${await ctx.signinHint()}` };
    }
    if (error instanceof MoodleWsError && error.code === "bot_protection") {
      return { ok: false, error: "The university's bot check answered instead of Moodle for this request. Some universities put this check on particular files; the student can open the item in Moodle directly." };
    }
    const message = (error instanceof Error ? error.message : String(error)).replace(/token=[^&\s]+/gi, "token=…");
    // Only Moodle's own failures are "Moodle request failed"; a bad argument (a date, a course ID) says what to fix as it is.
    return { ok: false, error: error instanceof MoodleWsError ? `Moodle request failed: ${message}` : message };
  }
}

/** "week1/notes.pdf" from a pluginfile URL's ".../content/<revision>/week1/notes.pdf" (query string, and any token in it, dropped). */
export function filePathInActivity(fileUrl: string): string | undefined {
  try {
    const inside = /\/content\/\d+\/(.+)$/.exec(new URL(fileUrl).pathname)?.[1];
    return inside ? decodeURIComponent(inside) : undefined;
  } catch {
    return undefined;
  }
}

async function readResource(ctx: MoodleContext, client: TokenMoodleClient, fileId: string, format: string): Promise<ToolText> {
  const result = (await client.fetchResource(fileId)) as {
    content: Array<{ type: string; text?: string; resource?: { uri: string; mimeType: string; text?: string; blob?: string } }>;
  };
  const resource = result.content.find((item) => item.type === "resource")?.resource;
  if (!resource) return { ok: false, error: "Moodle returned no file content." };
  const filename = decodeURIComponent(resource.uri.split("/").pop() ?? "document");
  const mimeType = resource.mimeType;
  let text: string;
  let extraction: string;
  if (resource.text !== undefined) {
    text = /html/.test(mimeType) && format !== "text" ? htmlToText(resource.text) : /html/.test(mimeType) ? htmlToText(resource.text) : resource.text;
    extraction = "text";
  } else {
    if (!ctx.ai) return { ok: false, error: "This Worker has no Workers AI binding, so it cannot convert documents. Add `\"ai\": { \"binding\": \"AI\" }` to wrangler.jsonc." };
    const bytes = Uint8Array.from(atob(resource.blob ?? ""), (c) => c.charCodeAt(0));
    const converted = await ctx.ai.toMarkdown({ name: filename, blob: new Blob([bytes], { type: mimeType }) });
    const one = Array.isArray(converted) ? converted[0] : converted;
    if (!one || one.format === "error") {
      return { ok: false, error: `Cloudflare could not convert ${filename} (${mimeType})${one && "error" in one ? `: ${String((one as { error?: string }).error)}` : ""}.` };
    }
    text = (one as { data: string }).data;
    extraction = "markdown (Cloudflare Workers AI toMarkdown)";
  }
  const truncated = text.length > MAX_DOCUMENT_CHARS;
  const body = truncated ? `${text.slice(0, MAX_DOCUMENT_CHARS)}\n[truncated]` : text;
  const ref = (ctx.state.files ?? []).find(([id]) => id === fileId)?.[1];
  if (ref) {
    // Remember what the student read so document_search can find it again; a failure here never blocks the answer.
    await ctx.vault.cacheDocument({
      // The file's path inside the activity (subfolders included), so two notes.pdf in one folder stay apart.
      sourceKey: `moodle:course:${ref.courseId}:module:${ref.moduleId}:file:${filePathInActivity(ref.fileUrl) ?? filename}`,
      title: filename, mimeType, courseId: ref.courseId, moduleId: ref.moduleId, moduleName: ref.moduleName,
      truncated, text: text.slice(0, MAX_DOCUMENT_CHARS),
    }).catch(() => undefined);
  }
  const metadata = [`# ${filename}`, `- MIME: ${mimeType}`, `- Extraction format: ${extraction}`, `- Truncated: ${truncated ? "yes" : "no"}`].join("\n");
  return { ok: true, text: `${metadata}\n\n${body}` };
}

/** Daily check: does Moodle still accept the token? Marks it invalid so the next call shows a setup link. */
export async function checkMoodle(vault: DurableObjectStub<StudentVault>, signin: MoodleSignin): Promise<void> {
  try {
    await new MoodleWsClient({ siteUrl: signin.siteUrl, token: signin.token, timeoutMs: 20_000 }).call("core_webservice_get_site_info");
    await vault.setValue("moodle", { ...signin, lastCheckedAt: new Date().toISOString() });
  } catch (error) {
    if (error instanceof MoodleWsError && error.code === "invalid_token") {
      await vault.setValue("moodle", { ...signin, lastCheckedAt: new Date().toISOString(), invalidSince: new Date().toISOString() });
    }
  }
}
