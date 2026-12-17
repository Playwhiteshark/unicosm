import * as z from "zod/v4";

import { expandCalendar, ianaZone, looksLikeCalendar, wallClock, zonedToUtc, type TimetableOccurrence } from "./ical.js";

/**
 * The timetable module: the student's own calendar feeds (a private iCal link
 * from the university's timetable, or a calendar they already keep it in) plus
 * their Moodle deadlines, which need no setup. Shared by the local server and
 * the Cloudflare Worker; each supplies where feed links and the cache live.
 */

export interface TimetableFeed {
  name: string;
  url: string;
  addedAt: string;
}

export interface TimetableCache {
  fingerprint: string;
  fetchedAt: string;
  windowFrom: string;
  windowTo: string;
  feeds: Array<{ name: string; ok: boolean; events: number; error?: string }>;
  occurrences: TimetableOccurrence[];
}

export interface MoodleDeadline {
  title: string;
  due: string;
  course?: string | undefined;
  courseId?: number | undefined;
  module?: string | undefined;
  action?: string | undefined;
  overdue?: boolean | undefined;
  url?: string | undefined;
}

export interface TimetableDeps {
  feeds: () => Promise<TimetableFeed[]>;
  readCache: () => Promise<TimetableCache | undefined>;
  writeCache: (cache: TimetableCache) => Promise<void>;
  /** The student's Moodle deadlines, when Moodle is signed in (more: the list was cut short); throws or returns undefined otherwise. */
  deadlines?: (fromMs: number, toMs: number) => Promise<MoodleDeadline[] | { deadlines: MoodleDeadline[]; more?: boolean } | undefined>;
  fetchImpl?: typeof fetch;
  userAgent?: string;
  timeZone: string;
  /** Where the student adds a calendar link (shown when none is set up). */
  setupHint?: () => Promise<string>;
  /** Profile text on where this university's timetable link is. */
  linkHelp?: string;
  now?: () => Date;
}

export const TIMETABLE_REFRESH_MS = 30 * 60_000;
const WINDOW_BACK_MS = 30 * 86_400_000;
const WINDOW_AHEAD_MS = 200 * 86_400_000;
const MAX_CACHED_OCCURRENCES = 2_000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;
export const MAX_FEEDS = 5;
const DEFAULT_USER_AGENT = "Unicosm (personal study assistant)";

export const timetableEventsInput = z.object({
  from: z.string().optional().describe("Start: today, tomorrow, YYYY-MM-DD (local) or an ISO date-time. Default: today."),
  to: z.string().optional().describe("End (exclusive), same formats. Default: from + days."),
  days: z.number().int().min(1).max(62).default(7),
  query: z.string().optional().describe("Words that must all appear, e.g. a module code, 'lab', a room or a lecturer."),
  includeDeadlines: z.boolean().default(true),
  limit: z.number().int().min(1).max(200).default(60),
});

export const timetableNextInput = z.object({
  query: z.string().optional().describe("e.g. 'COMP0202 lecture', 'lab', 'tutorial'. Empty: the next thing at all."),
  after: z.string().optional().describe("ISO date-time or YYYY-MM-DD; default now."),
  includeDeadlines: z.boolean().default(true),
});

export const TIMETABLE_EVENTS_DESCRIPTION =
  "The student's timetable (lectures, labs, tutorials, rooms) from their own calendar link, plus their Moodle deadlines, for a date range. Use for 'what's on tomorrow', 'where is my lab', 'what's due this week'.";
export const TIMETABLE_NEXT_DESCRIPTION =
  "The student's next timetable event or Moodle deadline matching a query, e.g. 'when is my next COMP0202 lecture', 'where is my next lab'.";

/** webcal:// becomes https://; anything but an https link is refused. */
export function normalizeFeedUrl(input: string): string {
  const trimmed = input.trim().replace(/^<|>$/g, "");
  let url: URL;
  try {
    url = new URL(trimmed.replace(/^webcals?:\/\//i, "https://"));
  } catch {
    throw new Error("That isn't a link. Copy the calendar's https:// (or webcal://) link.");
  }
  if (url.protocol !== "https:") throw new Error("Use the calendar's https:// (or webcal://) link.");
  if (url.username || url.password) throw new Error("Use a calendar link without a username or password in it.");
  return url.toString();
}

/** A name for a new calendar that no saved one already has. */
export function defaultFeedName(feeds: Array<{ name: string }>): string {
  const taken = new Set(feeds.map((feed) => feed.name));
  if (!taken.has("Timetable")) return "Timetable";
  for (let n = 2; ; n += 1) if (!taken.has(`Calendar ${n}`)) return `Calendar ${n}`;
}

/** Safe to show: the host and a hint of the path, never the private part. */
export function redactFeedUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}/…`;
  } catch {
    return "(invalid link)";
  }
}

export async function fetchFeed(url: string, fetchImpl: typeof fetch = fetch, userAgent = DEFAULT_USER_AGENT): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: { Accept: "text/calendar, */*;q=0.5", "User-Agent": userAgent }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    // Never pass the runtime's message on: some include the full (private) address.
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new Error(`couldn't reach ${redactFeedUrl(url)}${timedOut ? " (it took too long to answer)" : ""}`);
  }
  if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410) {
    throw new Error(`${redactFeedUrl(url)} answered HTTP ${response.status}: the link may have been reset or turned off; copy a fresh one`);
  }
  if (!response.ok) throw new Error(`${redactFeedUrl(url)} answered HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_FEED_BYTES) throw new Error(`the calendar at ${redactFeedUrl(url)} is larger than ${MAX_FEED_BYTES / 1024 / 1024} MB`);
  const body = await response.text();
  if (body.length > MAX_FEED_BYTES) throw new Error(`the calendar at ${redactFeedUrl(url)} is larger than ${MAX_FEED_BYTES / 1024 / 1024} MB`);
  if (!looksLikeCalendar(body)) {
    throw new Error(`${redactFeedUrl(url)} didn't return a calendar (it may need a sign-in, or the link was reset); copy the calendar link again`);
  }
  return body;
}

const KINDS: Array<[string, RegExp]> = [
  ["exam", /\b(exam|examination|assessment|test)\b/i],
  ["lab", /\b(lab|labs|laboratory|practical|practicals)\b/i],
  ["tutorial", /\b(tutorial|tut|tutorials|small group)\b/i],
  ["seminar", /\bseminar/i],
  ["workshop", /\bworkshop/i],
  ["lecture", /\b(lecture|lectures|lect|lec)\b/i],
  ["office hours", /\boffice hours?\b/i],
];

export function classify(title: string, description = ""): { kind: string; moduleCode?: string } {
  const kind = KINDS.find(([, pattern]) => pattern.test(title))?.[0] ?? KINDS.find(([, pattern]) => pattern.test(description))?.[0] ?? "event";
  const code = /\b([A-Z]{2,5}[- ]?\d{3,5}[A-Z]?)\b/.exec(`${title} ${description}`)?.[1];
  return { kind, ...(code ? { moduleCode: code.replace(/[- ]/, "") } : {}) };
}

function fingerprint(feeds: TimetableFeed[]): string {
  return feeds.map((feed) => `${feed.name}\u0000${feed.url}\u0000${feed.addedAt}`).join("\u0001");
}

/** Parse "today", "tomorrow", YYYY-MM-DD (local midnight) or an ISO date-time. */
export function parseWhen(value: string | undefined, now: Date, timeZone: string): Date | undefined {
  if (!value?.trim()) return undefined;
  const v = value.trim().toLowerCase();
  const today = wallClock(now.getTime(), timeZone);
  const midnight = (offsetDays: number) => {
    const base = new Date(Date.UTC(today.year, today.month - 1, today.day + offsetDays));
    return new Date(zonedToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), 0, 0, 0, timeZone));
  };
  if (v === "today") return midnight(0);
  if (v === "tomorrow") return midnight(1);
  if (v === "yesterday") return midnight(-1);
  if (v === "now") return now;
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (date) return new Date(zonedToUtc(Number(date[1]), Number(date[2]), Number(date[3]), 0, 0, 0, timeZone));
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Couldn't read the date "${value}". Use today, tomorrow, YYYY-MM-DD or an ISO date-time.`);
  return parsed;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");

/** "Mon 12 Oct 2026, 09:00" in the student's zone (formatted by hand so every runtime prints the same). */
function localLabel(iso: string, timeZone: string, allDay: boolean): string {
  const w = wallClock(Date.parse(iso), timeZone);
  const weekday = WEEKDAYS[new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()];
  const date = `${weekday} ${w.day} ${MONTHS[w.month - 1]} ${w.year}`;
  return allDay ? date : `${date}, ${pad(w.hour)}:${pad(w.minute)}`;
}

function localTime(iso: string, timeZone: string): string {
  const w = wallClock(Date.parse(iso), timeZone);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

interface Item {
  kind: string;
  title: string;
  start: string;
  end?: string;
  when: string;
  allDay?: boolean;
  location?: string;
  moduleCode?: string;
  course?: string;
  description?: string;
  source: string;
  url?: string;
  action?: string;
  overdue?: boolean;
}

function matches(item: Item, query: string | undefined): boolean {
  if (!query?.trim()) return true;
  const haystack = [item.title, item.location, item.description, item.moduleCode, item.course, item.kind, item.source].filter(Boolean).join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((term) => haystack.includes(term));
}

/**
 * Keep at most MAX_CACHED_OCCURRENCES, dropping past events (oldest first) before
 * future ones (farthest first), and shrink the window the cache claims to cover
 * so a later question about a dropped time fetches the feed again.
 */
/** The same wall-clock time `days` calendar days later in a zone (a day isn't always 24 hours). */
export function addLocalDays(date: Date, days: number, timeZone: string): Date {
  const w = wallClock(date.getTime(), timeZone);
  const day = new Date(Date.UTC(w.year, w.month - 1, w.day + days));
  return new Date(zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), w.hour, w.minute, w.second, timeZone));
}

export function trimOccurrences(sorted: TimetableOccurrence[], nowMs: number, fromMs: number, toMs: number, max = MAX_CACHED_OCCURRENCES): { occurrences: TimetableOccurrence[]; from: number; to: number } {
  if (sorted.length <= max) return { occurrences: sorted, from: fromMs, to: toMs };
  const past = sorted.filter((o) => Date.parse(o.end) <= nowMs);
  const ahead = sorted.filter((o) => Date.parse(o.end) > nowMs);
  const keptAhead = ahead.slice(0, max);
  const keptPast = past.slice(past.length - Math.max(0, max - keptAhead.length));
  const droppedPast = past.slice(0, past.length - keptPast.length);
  const from = droppedPast.length ? Math.max(fromMs, ...droppedPast.map((o) => Date.parse(o.end))) : fromMs;
  const to = ahead.length > max ? Math.min(toMs, Date.parse(ahead[max]!.start)) : toMs;
  return { occurrences: [...keptPast, ...keptAhead].sort((a, b) => a.start.localeCompare(b.start)), from, to };
}

export class TimetableService {
  constructor(private readonly deps: TimetableDeps) {}

  private get timeZone(): string {
    return ianaZone(this.deps.timeZone) ?? "UTC";
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** Cached occurrences covering [from, to), refreshed every 30 minutes or when the feeds change. */
  async occurrences(from: Date, to: Date): Promise<{ cache?: TimetableCache; feeds: TimetableFeed[] }> {
    const feeds = await this.deps.feeds();
    if (!feeds.length) return { feeds };
    const now = this.now();
    const cached = await this.deps.readCache();
    const fresh = cached
      && cached.fingerprint === fingerprint(feeds)
      && now.getTime() - Date.parse(cached.fetchedAt) < TIMETABLE_REFRESH_MS
      && Date.parse(cached.windowFrom) <= from.getTime()
      && Date.parse(cached.windowTo) >= to.getTime();
    if (fresh) return { cache: cached, feeds };

    const windowFrom = new Date(Math.min(from.getTime(), now.getTime() - WINDOW_BACK_MS));
    const windowTo = new Date(Math.max(to.getTime(), now.getTime() + WINDOW_AHEAD_MS));
    const results = await Promise.all(feeds.map(async (feed) => {
      let body: string;
      try {
        body = await fetchFeed(feed.url, this.deps.fetchImpl, this.deps.userAgent);
      } catch (error) {
        return { status: { name: feed.name, ok: false, events: 0, error: error instanceof Error ? error.message : String(error) }, occurrences: [] as TimetableOccurrence[] };
      }
      try {
        // A generous safety bound per feed; the cache is trimmed sensibly below.
        const occurrences = expandCalendar(body, { from: windowFrom, to: windowTo, defaultTimeZone: this.timeZone, source: feed.name, maxOccurrences: 4 * MAX_CACHED_OCCURRENCES });
        return { status: { name: feed.name, ok: true, events: occurrences.length }, occurrences };
      } catch {
        // Parser messages can quote the feed's raw lines; say only what happened.
        return { status: { name: feed.name, ok: false, events: 0, error: `the calendar at ${redactFeedUrl(feed.url)} couldn't be read (it isn't valid iCalendar)` }, occurrences: [] as TimetableOccurrence[] };
      }
    }));
    // A feed that failed this time keeps its last good events rather than vanishing.
    const previous = cached?.fingerprint === fingerprint(feeds) ? cached : undefined;
    const occurrences = results.flatMap((result) =>
      result.status.ok ? result.occurrences : (previous?.occurrences ?? []).filter((o) => o.source === result.status.name));
    occurrences.sort((a, b) => a.start.localeCompare(b.start));
    const kept = trimOccurrences(occurrences, now.getTime(), windowFrom.getTime(), windowTo.getTime());
    const cache: TimetableCache = {
      fingerprint: fingerprint(feeds),
      fetchedAt: now.toISOString(),
      windowFrom: new Date(kept.from).toISOString(),
      windowTo: new Date(kept.to).toISOString(),
      feeds: results.map((result) => result.status),
      occurrences: kept.occurrences,
    };
    if (results.some((result) => result.status.ok)) await this.deps.writeCache(cache);
    return { cache, feeds };
  }

  private toItems(cache: TimetableCache | undefined, from: Date, to: Date): Item[] {
    const tz = this.timeZone;
    return (cache?.occurrences ?? [])
      .filter((o) => Date.parse(o.end) > from.getTime() && Date.parse(o.start) < to.getTime())
      .map((o) => {
        const { kind, moduleCode } = classify(o.title, o.description);
        return {
          kind,
          title: o.title,
          start: o.start,
          end: o.end,
          when: o.allDay ? `${localLabel(o.start, tz, true)} (all day)` : `${localLabel(o.start, tz, false)}–${localTime(o.end, tz)}`,
          ...(o.allDay ? { allDay: true } : {}),
          ...(o.location ? { location: o.location } : {}),
          ...(moduleCode ? { moduleCode } : {}),
          ...(o.description ? { description: o.description } : {}),
          source: o.source,
        };
      });
  }

  private async deadlineItems(from: Date, to: Date): Promise<{ items: Item[]; note?: string }> {
    if (!this.deps.deadlines) return { items: [] };
    try {
      const found = await this.deps.deadlines(from.getTime(), to.getTime());
      if (!found) return { items: [], note: "Moodle isn't signed in, so Moodle deadlines aren't included." };
      const listed = Array.isArray(found) ? { deadlines: found, more: false } : found;
      // Moodle's range includes its end; this one doesn't.
      const deadlines = listed.deadlines.filter((d) => { const due = Date.parse(d.due); return due >= from.getTime() && due < to.getTime(); });
      const more = listed.more;
      return {
        ...(more ? { note: `Only the first ${listed.deadlines.length} Moodle deadlines in this range are listed; ask about a shorter range for the rest.` } : {}),
        items: deadlines.map((d) => ({
          kind: "deadline",
          title: d.title,
          start: d.due,
          when: `due ${localLabel(d.due, this.timeZone, false)}`,
          ...(d.course ? { course: d.course } : {}),
          source: "moodle",
          ...(d.url ? { url: d.url } : {}),
          ...(d.action ? { action: d.action } : {}),
          ...(d.overdue ? { overdue: true } : {}),
        })),
      };
    } catch (error) {
      return { items: [], note: `Moodle deadlines couldn't be read: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  private async noFeedsNote(): Promise<string> {
    const where = this.deps.linkHelp ? ` ${this.deps.linkHelp}` : "";
    const hint = this.deps.setupHint ? ` ${await this.deps.setupHint()}` : "";
    return `No timetable calendar link is set up yet, so only Moodle deadlines are shown.${where}${hint}`;
  }

  async events(input: z.infer<typeof timetableEventsInput>) {
    const now = this.now();
    const tz = this.timeZone;
    const from = parseWhen(input.from, now, tz) ?? parseWhen("today", now, tz)!;
    const to = parseWhen(input.to, now, tz) ?? addLocalDays(from, input.days, tz);
    if (to.getTime() <= from.getTime()) throw new Error("`to` must be after `from`.");
    const { cache, feeds } = await this.occurrences(from, to);
    const deadlines = input.includeDeadlines ? await this.deadlineItems(from, to) : { items: [] };
    const items = [...this.toItems(cache, from, to), ...deadlines.items]
      .filter((item) => matches(item, input.query))
      .sort((a, b) => a.start.localeCompare(b.start));
    const notes = [
      ...(feeds.length ? [] : [await this.noFeedsNote()]),
      ...(cache?.feeds.filter((f) => !f.ok).map((f) => `Calendar "${f.name}" couldn't be refreshed: ${f.error}`) ?? []),
      ...(deadlines.note ? [deadlines.note] : []),
    ];
    return {
      timeZone: tz,
      now: localLabel(now.toISOString(), tz, false),
      range: { from: from.toISOString(), to: to.toISOString(), fromLocal: localLabel(from.toISOString(), tz, false), toLocal: localLabel(to.toISOString(), tz, false) },
      calendarLinks: feeds.length,
      count: items.length,
      events: items.slice(0, input.limit),
      ...(items.length > input.limit ? { more: items.length - input.limit } : {}),
      ...(notes.length ? { notes } : {}),
    };
  }

  async next(input: z.infer<typeof timetableNextInput>) {
    const now = this.now();
    const after = parseWhen(input.after, now, this.timeZone) ?? now;
    const to = new Date(after.getTime() + 180 * 86_400_000);
    const { cache, feeds } = await this.occurrences(after, to);
    const deadlines = input.includeDeadlines ? await this.deadlineItems(after, new Date(after.getTime() + 60 * 86_400_000)) : { items: [] };
    const items = [...this.toItems(cache, after, to), ...deadlines.items]
      .filter((item) => Date.parse(item.start) >= after.getTime() || (item.end && Date.parse(item.end) > after.getTime()))
      .filter((item) => matches(item, input.query))
      .sort((a, b) => a.start.localeCompare(b.start));
    const notes = [
      ...(feeds.length ? [] : [await this.noFeedsNote()]),
      ...(cache?.feeds.filter((f) => !f.ok).map((f) => `Calendar "${f.name}" couldn't be refreshed: ${f.error}`) ?? []),
      ...(deadlines.note ? [deadlines.note] : []),
    ];
    return {
      timeZone: this.timeZone,
      now: localLabel(now.toISOString(), this.timeZone, false),
      ...(input.query ? { query: input.query } : {}),
      calendarLinks: feeds.length,
      next: items[0] ?? null,
      after: items.slice(1, 3),
      ...(items.length ? {} : { found: "nothing matching in the next 180 days (60 for deadlines)" }),
      ...(notes.length ? { notes } : {}),
    };
  }

  async status() {
    const feeds = await this.deps.feeds();
    const cache = await this.deps.readCache();
    return {
      feeds: feeds.map((feed) => {
        const state = cache?.fingerprint === fingerprint(feeds) ? cache.feeds.find((f) => f.name === feed.name) : undefined;
        return { name: feed.name, link: redactFeedUrl(feed.url), addedAt: feed.addedAt, ...(state ? { lastRefresh: cache!.fetchedAt, ok: state.ok, events: state.events, ...(state.error ? { error: state.error } : {}) } : {}) };
      }),
    };
  }
}
