import { MoodleWsClient } from "../../../src/moodle/ws-client.js";
import { TokenMoodleClient } from "../../../src/moodle/token-client.js";
import { TimetableService, timetableEventsInput, timetableNextInput } from "../../../src/timetable/service.js";
import type { ToolText } from "./moodle.js";
import type { WorkerProfile } from "./profiles.js";
import type { StudentVault, VaultState } from "./vault.js";

/** timetable_events and timetable_next in the Worker: the student's calendar links from the vault plus Moodle deadlines. */
export const TIMETABLE_TOOLS = new Set(["timetable_events", "timetable_next"]);

export function timetableService(profile: WorkerProfile, state: VaultState, vault: DurableObjectStub<StudentVault>, hint: () => Promise<string>): TimetableService {
  const moodle = state.moodle && !state.moodle.invalidSince && state.moodle.siteUrl === profile.moodleUrl ? state.moodle : undefined;
  return new TimetableService({
    feeds: async () => state.timetable ?? [],
    readCache: async () => (await vault.timetableCache()) ?? undefined,
    writeCache: async (cache) => { await vault.setTimetableCache(cache); },
    deadlines: async (fromMs, toMs) => {
      if (!moodle) return undefined;
      const client = new TokenMoodleClient(new MoodleWsClient({ siteUrl: moodle.siteUrl, token: moodle.token, timeoutMs: 20_000 }), { timeZone: profile.timeZone ?? "UTC" });
      // Workers Free: 50 outside requests per call, shared with the calendar feeds.
      return await client.deadlines(fromMs, toMs, { maxPages: 4 });
    },
    timeZone: profile.timeZone ?? "UTC",
    userAgent: "Unicosm (personal study assistant)",
    ...(profile.timetable?.help ? { linkHelp: profile.timetable.help } : {}),
    setupHint: async () => `Add the link on the setup page: ${await hint()}`,
  });
}

export async function runTimetableTool(service: TimetableService, tool: string, args: Record<string, unknown>): Promise<ToolText> {
  try {
    const value = tool === "timetable_next" ? await service.next(timetableNextInput.parse(args)) : await service.events(timetableEventsInput.parse(args));
    return { ok: true, text: JSON.stringify(value, null, 2) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
