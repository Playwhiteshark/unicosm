import fs from "node:fs";
import path from "node:path";

import type { McpServer } from "@modelcontextprotocol/server";

import { dataPath } from "../paths.js";
import type { TimetableProfile } from "../profiles.js";
import {
  defaultFeedName,
  fetchFeed,
  MAX_FEEDS,
  normalizeFeedUrl,
  redactFeedUrl,
  TIMETABLE_EVENTS_DESCRIPTION,
  TIMETABLE_NEXT_DESCRIPTION,
  timetableEventsInput,
  timetableNextInput,
  TimetableService,
  type TimetableDeps,
  type TimetableCache,
  type TimetableFeed,
} from "./service.js";

/**
 * The timetable module on a computer (or an always-on helper). Calendar links are
 * kept in `<settings folder>/timetable.json` (readable only by the user), or
 * given in UNICOSM_TIMETABLE_URL (one or more links, space-separated). The
 * parsed calendar is cached in memory only.
 */

interface SavedFeeds {
  version: 1;
  feeds: TimetableFeed[];
}

export function timetableFile(): string {
  return path.resolve(process.env.UNICOSM_TIMETABLE_FILE?.trim() || dataPath("timetable.json"));
}

export function readFeeds(): TimetableFeed[] {
  const fromEnv = process.env.UNICOSM_TIMETABLE_URL?.trim();
  if (fromEnv) {
    return fromEnv.split(/\s+/).filter(Boolean).slice(0, MAX_FEEDS).map((url, index) => ({
      name: index === 0 ? "Timetable" : `Calendar ${index + 1}`,
      url: normalizeFeedUrl(url),
      addedAt: "environment",
    }));
  }
  try {
    const saved = JSON.parse(fs.readFileSync(timetableFile(), "utf8")) as Partial<SavedFeeds>;
    return saved.version === 1 && Array.isArray(saved.feeds) ? saved.feeds.filter((feed) => feed && typeof feed.url === "string").slice(0, MAX_FEEDS) : [];
  } catch {
    return [];
  }
}

function writeFeeds(feeds: TimetableFeed[]): void {
  const file = timetableFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, feeds } satisfies SavedFeeds, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function registerTimetableTools(server: McpServer, options: {
  timeZone: string;
  profile?: TimetableProfile | undefined;
  deadlines: NonNullable<TimetableDeps["deadlines"]>;
}): TimetableService {
  let cache: TimetableCache | undefined;
  const service = new TimetableService({
    feeds: async () => readFeeds(),
    readCache: async () => cache,
    writeCache: async (value) => { cache = value; },
    deadlines: options.deadlines,
    timeZone: options.timeZone,
    ...(options.profile?.help ? { linkHelp: options.profile.help } : {}),
    setupHint: async () => "Run `unicosm signin timetable` on this computer and paste the link.",
  });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const run = async (work: () => Promise<unknown>) => {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(await work(), null, 2) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
    }
  };
  server.registerTool("timetable_events", { title: "Timetable and deadlines", description: TIMETABLE_EVENTS_DESCRIPTION, inputSchema: timetableEventsInput, annotations }, async (input) => run(() => service.events(input)));
  server.registerTool("timetable_next", { title: "Next timetable event", description: TIMETABLE_NEXT_DESCRIPTION, inputSchema: timetableNextInput, annotations }, async (input) => run(() => service.next(input)));
  return service;
}

/** `unicosm signin timetable [--name <name>] [--list] [--remove <name>] [--forget]`. */
export async function addTimetableLink(flags: string[]): Promise<void> {
  await import("../load-settings.js");
  const { loadProfile } = await import("../profiles.js");
  const { Prompter } = await import("../setup/prompt.js");
  const flag = (name: string) => {
    const index = flags.indexOf(name);
    return index >= 0 ? flags[index + 1] : undefined;
  };
  const feeds = readFeeds();
  if (process.env.UNICOSM_TIMETABLE_URL?.trim()) {
    console.error("UNICOSM_TIMETABLE_URL is set, so it decides the calendars; change it in your settings instead.");
    return;
  }
  if (flags.includes("--list")) {
    console.log(feeds.length ? feeds.map((feed) => `${feed.name}: ${redactFeedUrl(feed.url)} (added ${feed.addedAt})`).join("\n") : "No calendar links saved.");
    return;
  }
  if (flags.includes("--forget")) {
    fs.rmSync(timetableFile(), { force: true });
    console.log("Removed every saved calendar link.");
    return;
  }
  const remove = flag("--remove");
  if (remove) {
    writeFeeds(feeds.filter((feed) => feed.name !== remove));
    console.log(`Removed "${remove}".`);
    return;
  }

  const profile = loadProfile();
  const name = flag("--name") ?? defaultFeedName(feeds);
  if (flags.includes("--page")) {
    const { timetableLinkPage } = await import("./link-page.js");
    await timetableLinkPage({ name, help: profile.timetable?.help, site: profile.timetable?.url, save: (url) => saveFeed(feeds, name, url) });
    return;
  }
  const prompt = new Prompter();
  try {
    prompt.say(profile.timetable?.help ?? "Copy your timetable's calendar link (iCal / ICS / webcal) from your university's timetable site.");
    if (profile.timetable?.url) prompt.say(`Timetable site: ${profile.timetable.url}`);
    prompt.say("Already in Google Calendar? Use the same link you subscribed with, or Google's \"Secret address in iCal format\" for that calendar.");
    prompt.say("Press Enter without a link to skip; Moodle deadlines work without one.");
    for (;;) {
      const pasted = await prompt.ask("Paste the calendar link");
      if (!pasted) {
        prompt.say("Skipped. Add it later with: unicosm signin timetable");
        return;
      }
      try {
        const count = await saveFeed(feeds, name, pasted);
        prompt.say(`Saved "${name}" (${count} events in the calendar). It's kept in ${timetableFile()}; nothing else is stored.`);
        return;
      } catch (error) {
        prompt.say(`${error instanceof Error ? error.message : String(error)} Try again, or press Enter to skip.`);
      }
    }
  } finally {
    prompt.close();
  }
}

/** Check a pasted link (it must be a calendar), then keep it. Returns the number of events. */
export async function saveFeed(feeds: TimetableFeed[], name: string, pasted: string): Promise<number> {
  const url = normalizeFeedUrl(pasted);
  const body = await fetchFeed(url);
  const count = (body.match(/BEGIN:VEVENT/g) ?? []).length;
  const next = [...feeds.filter((feed) => feed.name !== name && feed.url !== url), { name, url, addedAt: new Date().toISOString() }];
  if (next.length > MAX_FEEDS) throw new Error(`At most ${MAX_FEEDS} calendars; remove one with --remove <name>.`);
  writeFeeds(next);
  return count;
}
