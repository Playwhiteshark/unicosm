import type { DeviceToolCall, DeviceToolResult } from "../device-session.js";
import { findUpdate, NO_NOTICE_TOOLS, updateText, versionStatus } from "../../../src/updates.js";
import { UNICOSM_VERSION } from "./version.js";
import { setupLink } from "./links.js";
import { checkMoodle, runMoodleTool } from "./moodle.js";
import { moduleOn, resolveProfile } from "./profiles.js";
import { PUBLIC_TOOLS, runPublicTool } from "./public.js";
import { MoodleWsClient } from "../../../src/moodle/ws-client.js";
import { TokenMoodleClient } from "../../../src/moodle/token-client.js";
import { keepPanoptoAlive, runRecordingsTool } from "./panopto.js";
import { runTimetableTool, TIMETABLE_TOOLS, timetableService } from "./timetable.js";
import { keepUnionAlive, runUnionTool } from "./union.js";
import { readVault, vaultFor } from "./vault.js";

type BuiltinEnv = Env & { PAIRING_SECRET: string; AI?: Ai; UNICOSM_PROFILE?: string; UNICOSM_PROFILE_JSON?: string; MOODLE_URL?: string; TIME_ZONE?: string; UNICOSM_UPDATE_CHECK?: string };

/** The learning platform's tools (Moodle today). */
export const PLATFORM_TOOLS = new Set(["learning_platform_status", "courses", "course_outline", "find_activity", "announcements", "course_changes", "course_grades", "quiz_results", "course_resources", "read_resource"]);
// union_account_overview stays local-only (see docs/STUDENT-UNION-INTEGRATION.md).
export const UNION_TOOLS = new Set(["union_status", "union_account_section"]);
const RECORDING_TOOLS = new Set(["lecture_recordings", "recording_transcript"]);
const DOCUMENT_TOOLS = new Set(["document_search", "document_cache_status"]);

const done = (call: DeviceToolCall, outcome: { ok: true; text: string } | { ok: false; error: string }): DeviceToolResult =>
  outcome.ok ? { type: "tool_result", requestId: call.requestId, ok: true, content: outcome.text } : { type: "tool_result", requestId: call.requestId, ok: false, error: outcome.error };

/**
 * Serve a tool call inside the Worker. Returns null when the call should go to
 * the paired computer helper instead: something set up only on the computer
 * (a sign-in, recordings, calendar links, or documents read there) while the
 * Worker has nothing of its own for it.
 */
/** Is a university set up in this Worker (so it can answer, if only with what is missing)? */
export async function builtinReady(env: BuiltinEnv, accountId: string): Promise<boolean> {
  if (!(env as Partial<BuiltinEnv>).STUDENT_VAULT) return false;
  return !!resolveProfile(env, (await readVault(vaultFor(env, accountId))).site);
}

export async function runBuiltin(env: BuiltinEnv, accountId: string, origin: string, call: DeviceToolCall): Promise<DeviceToolResult | null> {
  if (!(env as Partial<BuiltinEnv>).STUDENT_VAULT) return null;
  const vault = vaultFor(env, accountId);
  const state = await readVault(vault);
  const profile = resolveProfile(env, state.site);
  const moodleReady = !!state.moodle && !state.moodle.invalidSince && state.moodle.siteUrl === profile?.moodleUrl;
  const unionReady = !!state.union && !state.union.invalidSince;
  const hint = async () => `Open this private link on any device to sign in (it works for 2 hours): ${await setupLink(origin, env.PAIRING_SECRET, accountId)}`;

  if (call.tool === "connector_status") {
    return done(call, { ok: true, text: JSON.stringify({
      runtime: "cloudflare-worker",
      ...(await versionStatus(UNICOSM_VERSION, "worker", { check: env.UNICOSM_UPDATE_CHECK })),
      university: profile?.name ?? null,
      moodleSite: profile?.moodleUrl ?? null,
      moodle: !state.moodle ? "not signed in" : state.moodle.siteUrl !== profile?.moodleUrl ? `signed in to a different site (${state.moodle.siteUrl}); sign in again` : state.moodle.invalidSince ? "sign-in expired" : `signed in since ${state.moodle.obtainedAt}`,
      union: profile && moduleOn(profile, "union") ? (state.union ? (state.union.invalidSince ? "sign-in ended" : `signed in since ${state.union.obtainedAt}`) : "not signed in") : "not on",
      publicModules: profile ? ["readinglists", "library", "discovery"].filter((m) => moduleOn(profile, m)) : [],
      timetable: profile && moduleOn(profile, "timetable") ? await timetableService(profile, state, vault, hint).status() : "not on",
      recordings: !profile?.panoptoUrl ? "need the computer helper" : state.panopto ? (state.panopto.invalidSince ? "Panopto sign-in ended" : `connected since ${state.panopto.obtainedAt}`) : "not connected (optional; see /setup)",
      // Never a signed setup link here: status answers get logged and pasted. Tools that need a sign-in give one.
      setup: "Open /setup on this connector's address with the pairing code, or call a Moodle tool for a private setup link.",
    }, null, 2) });
  }

  if (!profile) {
    // Nothing set up in the Worker: let a paired helper answer if there is one.
    if (state.moodle) return done(call, { ok: false, error: `Choose your university first. ${await hint()}` });
    return null;
  }

  if (PLATFORM_TOOLS.has(call.tool)) {
    if (!state.moodle && !profile.moodleUrl) return null;
    return done(call, await runMoodleTool({ profile, state, vault, ...(env.AI ? { ai: env.AI } : {}), signinHint: hint }, call.tool, call.arguments));
  }

  if (UNION_TOOLS.has(call.tool)) {
    if (!moduleOn(profile, "union")) return done(call, { ok: false, error: `${call.tool} is not switched on for ${profile.name}.` });
    const signin = state.union;
    if (!signin || signin.invalidSince) return done(call, { ok: false, error: `The Students' Union isn't signed in${signin?.invalidSince ? " any more (the site ended the sign-in)" : ""}. ${await hint()}` });
    const outcome = await runUnionTool(signin, call.tool, call.arguments);
    if (outcome.ok || outcome.signin) await vault.setValue("union", outcome.ok ? outcome.signin : outcome.signin!);
    if (!outcome.ok && outcome.expired) {
      await vault.setValue("union", { ...signin, invalidSince: new Date().toISOString() });
      return done(call, { ok: false, error: `${outcome.error} ${await hint()}` });
    }
    return done(call, outcome.ok ? { ok: true, text: outcome.text } : { ok: false, error: outcome.error });
  }

  if (RECORDING_TOOLS.has(call.tool)) {
    const panopto = state.panopto && !state.panopto.invalidSince && state.panopto.siteUrl === profile.panoptoUrl ? state.panopto : undefined;
    if (!moduleOn(profile, "recordings")) return done(call, { ok: false, error: `Lecture recordings aren't switched on for ${profile.name}.` });
    if (!profile.panoptoUrl) return done(call, { ok: false, error: `Lecture recordings for ${profile.name} need Unicosm running on a computer (the helper), which isn't connected right now; this university's profile has no Panopto address for the Worker.` });
    if (!panopto) return done(call, { ok: false, error: `Lecture recordings aren't connected${state.panopto?.invalidSince ? " any more (Panopto ended the sign-in)" : ""}. It's a one-time step on the setup page (Lecture recordings). ${await hint()}` });
    if (!moodleReady) return done(call, { ok: false, error: `Recordings are matched to Moodle courses, so Moodle needs to be signed in too. ${await hint()}` });
    const courseId = Number(call.arguments.courseId);
    const client = new TokenMoodleClient(new MoodleWsClient({ siteUrl: state.moodle!.siteUrl, token: state.moodle!.token, timeoutMs: 20_000 }), { timeZone: profile.timeZone ?? "UTC" });
    const course = (await client.courses()).find((c) => c.id === courseId);
    if (!course) return done(call, { ok: false, error: `Course ${courseId} is not one of your enrolled Moodle courses. Call the courses tool for valid course IDs.` });
    return done(call, await runRecordingsTool({ vault, signin: panopto, course, cachedFolder: state.panoptoFolders?.[String(courseId)] }, call.tool, call.arguments));
  }

  if (TIMETABLE_TOOLS.has(call.tool)) {
    if (!moduleOn(profile, "timetable")) return done(call, { ok: false, error: `The timetable isn't switched on for ${profile.name}.` });
    return done(call, await runTimetableTool(timetableService(profile, state, vault, hint), call.tool, call.arguments));
  }

  if (DOCUMENT_TOOLS.has(call.tool)) {
    const status = await vault.documentCacheStatus();
    if (call.tool === "document_cache_status") return done(call, { ok: true, text: JSON.stringify(status, null, 2) });
    const args = call.arguments;
    const query = String(args.query ?? "").trim();
    if (!query) return done(call, { ok: false, error: "Give a search query." });
    const result = await vault.searchDocuments(query, {
      ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
      ...(typeof args.courseId === "number" ? { courseId: args.courseId } : {}),
      ...(typeof args.provider === "string" ? { provider: args.provider } : {}),
    });
    return done(call, { ok: true, text: JSON.stringify({ ...result, note: result.cachedDocuments ? undefined : "Nothing has been read in this Worker yet: document_search only finds files opened earlier with read_resource." }, null, 2) });
  }

  if (PUBLIC_TOOLS.has(call.tool)) {
    const outcome = await runPublicTool(profile, call.tool, call.arguments);
    return outcome ? done(call, outcome) : done(call, { ok: false, error: `${call.tool} is not available for ${profile.name}.` });
  }
  return null;
}

/**
 * The update notice to add to an answer, at most once a day. It reads what the
 * daily check found, so an answer never waits for GitHub, and a failure here
 * never costs the student the answer.
 */
export async function workerUpdateNotice(env: BuiltinEnv, accountId: string, tool: string): Promise<string | undefined> {
  if (!(env as Partial<BuiltinEnv>).STUDENT_VAULT) return undefined;
  if (NO_NOTICE_TOOLS.has(tool) && tool !== "connector_status") return undefined;
  try {
    const update = await vaultFor(env, accountId).takeUpdateNotice(UNICOSM_VERSION);
    // connector_status has just said it, so it only counts as mentioned.
    return update && tool !== "connector_status" ? updateText(update, UNICOSM_VERSION, "worker") : undefined;
  } catch {
    return undefined;
  }
}

/** Daily: look for a newer Unicosm, keep the union session in use and notice expired sign-ins before the student does. */
export async function dailyCheck(env: BuiltinEnv): Promise<void> {
  if (!(env as Partial<BuiltinEnv>).STUDENT_VAULT) return;
  const vault = vaultFor(env, env.DEV_ACCOUNT_ID);
  const update = await findUpdate(UNICOSM_VERSION, "worker", { check: env.UNICOSM_UPDATE_CHECK });
  await vault.setUpdate(update ? { ...update, foundFor: UNICOSM_VERSION } : null);
  const state = await readVault(vault);
  if (state.moodle && !state.moodle.invalidSince) await checkMoodle(vault, state.moodle);
  if (state.union && !state.union.invalidSince) await keepUnionAlive(vault, state.union);
  if (state.panopto && !state.panopto.invalidSince) await keepPanoptoAlive(vault, state.panopto);
}
