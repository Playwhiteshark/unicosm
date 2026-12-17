import * as z from "zod/v4";

import { wallClock } from "../timetable/ical.js";
import { freeBlocks, libcalAvailability, libcalLocations, LibCalUnavailableError, type FetchLike, type LibCalFreeBlock, type LibCalRoom } from "./libcal.js";

/**
 * Bookable study spaces (group rooms, pods, seats) and when they are free,
 * from the library's public Springshare LibCal pages. Read-only: it never
 * books, and fetches only when the student asks (a handful of requests per
 * call, cached), with an honest User-Agent. Booking stays in the student's
 * browser through the returned link.
 */

export interface StudySpacesProfile {
  type: "libcal";
  baseUrl: string;
  /** Where students book (shown with every answer). */
  bookingUrl?: string;
  /** How many days ahead the library opens bookings. */
  advanceDays?: number;
  locations: Array<{ lid: number; name: string; groups: Array<{ gid: number; name: string }> }>;
}

export const studySpacesInput = z.object({
  location: z.string().optional().describe("Library or building name (or part of it), or \"all\" for every place. Leave out to list the places."),
  date: z.string().optional().describe("today, tomorrow or YYYY-MM-DD (bookings open a few days ahead). Default today."),
  from: z.string().regex(/^\d{1,2}:\d{2}$/).optional().describe("HH:MM, earliest start"),
  to: z.string().regex(/^\d{1,2}:\d{2}$/).optional().describe("HH:MM, latest end"),
  kind: z.enum(["group", "single", "any"]).default("group").describe("group rooms, single pods/seats/desks, or both"),
  minCapacity: z.number().int().min(1).max(50).optional(),
  minMinutes: z.number().int().min(15).max(600).default(60),
});

export const STUDY_SPACES_DESCRIPTION =
  "Free bookable study spaces (group study rooms, pods, seats) at the university's libraries for a day and time, from the library's public booking system. Read-only: gives booking links, never books. Call with no location to list the places, or location \"all\" to check every place at once.";

const SPACES_TTL_MS = 24 * 60 * 60_000;
const GRID_TTL_MS = 5 * 60_000;
/** Free blocks listed per room group; the answer says how many more there are. */
const MAX_BLOCKS = 40;
// Room groups checked at the same time.
const CONCURRENCY = 4;
const cache = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return value;
}

const SINGLE = /\b(pod|pods|seat|seats|desk|desks|study space|individual|single)\b/i;

function groupKind(name: string): "group" | "single" {
  return SINGLE.test(name) && !/\bgroup\b/i.test(name) ? "single" : "group";
}

function localDate(value: string | undefined, timeZone: string, now = new Date()): string {
  const v = value?.trim().toLowerCase();
  const pad = (n: number) => String(n).padStart(2, "0");
  if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (v && v !== "today" && v !== "tomorrow") throw new Error(`Couldn't read the date "${value}". Use today, tomorrow or YYYY-MM-DD.`);
  const w = wallClock(now.getTime(), timeZone);
  // Calendar arithmetic on the local date (adding 24 hours can land on the wrong day near a clock change).
  const day = new Date(Date.UTC(w.year, w.month - 1, w.day + (v === "tomorrow" ? 1 : 0)));
  return `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
}

export class StudySpacesService {
  /**
   * maxGroupsPerCall and maxPages exist for the Cloudflare Worker (Workers Free
   * allows 50 outside requests per call); on a computer there is no cap and the
   * booking grid is read to LibCal's default depth.
   */
  constructor(private readonly profile: StudySpacesProfile, private readonly options: { timeZone: string; fetchImpl?: FetchLike; userAgent?: string; now?: () => Date; maxGroupsPerCall?: number; maxPages?: number }) {}

  private base() {
    return { baseUrl: this.profile.baseUrl, ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}), ...(this.options.userAgent ? { userAgent: this.options.userAgent } : {}) };
  }

  async run(input: z.infer<typeof studySpacesInput>) {
    const bookingUrl = this.profile.bookingUrl ?? `${this.profile.baseUrl.replace(/\/+$/, "")}/spaces`;
    if (!input.location?.trim()) {
      return {
        places: this.profile.locations.map((l) => ({ location: l.name, spaces: l.groups.map((g) => `${g.name} (${groupKind(g.name)})`) })),
        bookingUrl,
        note: "Call again with a location, or \"all\" for every place (and optionally date, from, to, kind, minCapacity).",
      };
    }
    const wanted = input.location.trim().toLowerCase();
    const matches = wanted === "all" || wanted === "everywhere"
      ? this.profile.locations
      : this.profile.locations.filter((l) => l.name.toLowerCase().includes(wanted) || String(l.lid) === wanted);
    if (!matches.length) throw new Error(`No study-space location matches "${input.location}". Places: ${this.profile.locations.map((l) => l.name).join("; ")}.`);
    const date = localDate(input.date, this.options.timeZone, this.options.now?.());
    const groups = matches.flatMap((location) => location.groups
      .filter((g) => input.kind === "any" || groupKind(g.name) === input.kind)
      .map((group) => ({ location, group })));
    if (!groups.length) throw new Error(`${matches.map((l) => l.name).join(", ")} has no ${input.kind === "group" ? "group rooms" : "single spaces"}. Try kind "any".`);
    const chosen = groups.slice(0, this.options.maxGroupsPerCall ?? groups.length);

    const results: Array<{ location: string; space: string; free: Array<Omit<LibCalFreeBlock, "itemId" | "eid" | "gid" | "kind">>; moreFree?: number; moreFreeNote?: string; complete?: false }> = [];
    const problems: string[] = [];
    const checkGroup = async ({ location, group }: (typeof chosen)[number]) => {
      try {
        const rooms = await cached<LibCalRoom[]>(`spaces:${this.profile.baseUrl}:${location.lid}:${group.gid}`, SPACES_TTL_MS, async () =>
          (await libcalLocations({ ...this.base(), lid: location.lid, gid: group.gid })).rooms.filter((room) => room.gid === group.gid));
        const grid = await cached(`grid:${this.profile.baseUrl}:${location.lid}:${group.gid}:${date}`, GRID_TTL_MS, () =>
          libcalAvailability({ ...this.base(), lid: location.lid, gid: group.gid, date, rooms, ...(this.options.maxPages ? { maxPages: this.options.maxPages } : {}) }));
        const blocks = freeBlocks(grid.slots, rooms, {
          ...(input.from ? { from: input.from.padStart(5, "0") } : {}),
          ...(input.to ? { to: input.to.padStart(5, "0") } : {}),
          ...(input.minCapacity ? { minCapacity: input.minCapacity } : {}),
          minMinutes: input.minMinutes,
        });
        results.push({
          location: location.name,
          space: group.name,
          free: blocks.slice(0, MAX_BLOCKS).map(({ itemId: _i, eid: _e, gid: _g, kind: _k, ...rest }) => rest),
          ...(blocks.length > MAX_BLOCKS ? { moreFree: blocks.length - MAX_BLOCKS, moreFreeNote: "More free times than listed: narrow with from/to, minCapacity or minMinutes." } : {}),
          ...(grid.complete ? {} : { complete: false as const }),
        });
      } catch (error) {
        problems.push(`${location.name} / ${group.name}: ${error instanceof LibCalUnavailableError ? `the booking site didn't answer normally (${error.message}); check ${bookingUrl}` : error instanceof Error ? error.message : String(error)}`);
      }
    };
    for (let next = 0; next < chosen.length; next += CONCURRENCY) {
      await Promise.all(chosen.slice(next, next + CONCURRENCY).map(checkGroup));
    }
    const order = new Map(chosen.map(({ location, group }, i) => [`${location.name}\u0000${group.name}`, i]));
    results.sort((x, y) => order.get(`${x.location}\u0000${x.space}`)! - order.get(`${y.location}\u0000${y.space}`)!);
    return {
      date,
      ...(input.from || input.to ? { between: `${input.from ?? "opening"}–${input.to ?? "closing"}` } : {}),
      results,
      ...(groups.length > chosen.length ? { skipped: groups.slice(chosen.length).map((g) => `${g.location.name} / ${g.group.name}`), skippedNote: "Ask about these in another call by naming the location more precisely." } : {}),
      ...(problems.length ? { problems } : {}),
      bookingUrl,
      note: `Free times only; booking needs the student's own sign-in on the library site${this.profile.advanceDays ? ` and opens ${this.profile.advanceDays} days ahead` : ""}. Availability changes quickly.`,
    };
  }
}
