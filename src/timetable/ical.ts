import ICAL from "ical.js";

/**
 * Turns a calendar feed (iCalendar / .ics) into a flat list of occurrences in
 * a time window. Repeating events (RRULE), skipped dates (EXDATE) and moved
 * single occurrences (RECURRENCE-ID) are handled by ical.js. Time zones are
 * converted here with Intl from the TZID name, because many timetable feeds
 * name a zone ("Europe/London") without including its VTIMEZONE definition.
 */

export interface TimetableOccurrence {
  /** UTC ISO start/end. All-day events start at local midnight. */
  start: string;
  end: string;
  allDay: boolean;
  title: string;
  location?: string;
  description?: string;
  uid: string;
  /** Which feed it came from (its name). */
  source: string;
}

export interface ExpandOptions {
  from: Date;
  to: Date;
  /** Used for floating times, all-day events and unknown TZIDs. */
  defaultTimeZone: string;
  source: string;
  /** Stop after this many occurrences (whole feed). */
  maxOccurrences?: number;
}

const MAX_DESCRIPTION_CHARS = 300;
const MAX_ITERATIONS_PER_EVENT = 5_000;

/** Windows zone names that Outlook-made feeds use, mapped to IANA names. */
const WINDOWS_ZONES: Record<string, string> = {
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kiev",
  "Arabian Standard Time": "Asia/Dubai",
  "India Standard Time": "Asia/Kolkata",
  "China Standard Time": "Asia/Shanghai",
  "Singapore Standard Time": "Asia/Singapore",
  "Tokyo Standard Time": "Asia/Tokyo",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  UTC: "UTC",
};

const formatters = new Map<string, Intl.DateTimeFormat>();
const zones = new Map<string, string | undefined>();

/** A usable IANA zone for a TZID, or undefined. */
export function ianaZone(tzid: string | undefined): string | undefined {
  if (!tzid) return undefined;
  if (zones.has(tzid)) return zones.get(tzid);
  const cleaned = tzid.replace(/^\/+/, "").replace(/^"|"$/g, "").trim();
  const candidate = WINDOWS_ZONES[cleaned] ?? cleaned;
  let zone: string | undefined;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: candidate });
    zone = candidate;
  } catch {
    zone = undefined;
  }
  if (zones.size < 500) zones.set(tzid, zone);
  return zone;
}

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Wall-clock fields of an instant in a time zone. */
export function wallClock(ms: number, timeZone: string) {
  const parts = Object.fromEntries(formatterFor(timeZone).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  };
}

function offsetMs(timeZone: string, ms: number): number {
  const w = wallClock(ms, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

/** The UTC instant of a wall-clock time in a zone (DST-aware). */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, second: number, timeZone: string): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const first = offsetMs(timeZone, guess);
  const utc = guess - first;
  const second_ = offsetMs(timeZone, utc);
  return second_ === first ? utc : guess - second_;
}

/** The IANA zone a time names (its TZID), if any. */
function zoneOf(time: ICAL.Time): string | undefined {
  return ianaZone((time as unknown as { timezone?: string }).timezone) ?? ianaZone(time.zone?.tzid);
}

/**
 * fallbackZone is used when the time names no zone of its own: for a repeating
 * event's occurrences that is the zone of its DTSTART (ical.js doesn't carry a
 * TZID without a VTIMEZONE through recurrence), else the feed's default.
 */
function instant(time: ICAL.Time, fallbackZone: string, allDayZone = fallbackZone): number {
  if (time.isDate) return zonedToUtc(time.year, time.month, time.day, 0, 0, 0, allDayZone);
  if (time.zone === ICAL.Timezone.utcTimezone) return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  return zonedToUtc(time.year, time.month, time.day, time.hour, time.minute, time.second, zoneOf(time) ?? fallbackZone);
}

const text = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed || undefined;
};

/** Is this a calendar feed at all? (Expired links often come back as an HTML page.) */
export function looksLikeCalendar(body: string): boolean {
  return /^﻿?\s*BEGIN:VCALENDAR/i.test(body);
}

export function expandCalendar(ics: string, options: ExpandOptions): TimetableOccurrence[] {
  const fromMs = options.from.getTime();
  const toMs = options.to.getTime();
  const max = options.maxOccurrences ?? 5_000;
  const root = new ICAL.Component(ICAL.parse(ics));
  const vevents = root.getAllSubcomponents("vevent");

  // Moved or changed single occurrences belong to their repeating event.
  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  for (const vevent of vevents) {
    // exceptions: [] stops ical.js relating every sibling RECURRENCE-ID to this event whatever its UID; they are related by UID below.
    const event = new ICAL.Event(vevent, { exceptions: [] });
    if (event.isRecurrenceException()) exceptions.push(event);
    else if (event.uid && event.isRecurring()) masters.set(event.uid, event);
    else exceptions.push(event); // a plain single event; handled below like a standalone exception
  }
  const standalone: ICAL.Event[] = [];
  const related = new Map<ICAL.Event, ICAL.Event[]>();
  for (const event of exceptions) {
    const master = event.isRecurrenceException() ? masters.get(event.uid) : undefined;
    if (master) {
      master.relateException(event);
      related.set(master, [...(related.get(master) ?? []), event]);
    } else standalone.push(event);
  }

  const out: TimetableOccurrence[] = [];
  const push = (event: ICAL.Event, start: ICAL.Time, end: ICAL.Time | null, zone = options.defaultTimeZone) => {
    if (event.component.getFirstPropertyValue("status") === "CANCELLED") return;
    const startMs = instant(start, zone, options.defaultTimeZone);
    let endMs = end ? instant(end, zone, options.defaultTimeZone) : startMs + (start.isDate ? 86_400_000 : 0);
    if (endMs < startMs) endMs = startMs;
    if (endMs <= fromMs && startMs < fromMs) return;
    if (startMs >= toMs) return;
    const description = text(event.description);
    out.push({
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      allDay: start.isDate,
      title: text(event.summary) ?? "(untitled)",
      ...(text(event.location) ? { location: text(event.location)! } : {}),
      ...(description ? { description: description.slice(0, MAX_DESCRIPTION_CHARS) } : {}),
      uid: event.uid ?? "",
      source: options.source,
    });
  };

  for (const event of standalone) {
    if (out.length >= max) break;
    push(event, event.startDate, event.endDate);
  }
  for (const master of masters.values()) {
    const masterZone = zoneOf(master.startDate) ?? options.defaultTimeZone;
    const iterator = master.iterator();
    for (let i = 0; i < MAX_ITERATIONS_PER_EVENT && out.length < max; i += 1) {
      const next = iterator.next();
      if (!next) break;
      // Stop on the occurrence's original time: a moved one can land anywhere.
      if (instant(next, masterZone, options.defaultTimeZone) >= toMs) break;
      const details = master.getOccurrenceDetails(next);
      push(details.item, details.startDate, details.endDate, details.item === master ? masterZone : options.defaultTimeZone);
    }
    // Occurrences first due after the window but moved into it.
    for (const moved of related.get(master) ?? []) {
      if (out.length >= max) break;
      if (instant(moved.recurrenceId, masterZone, options.defaultTimeZone) >= toMs) push(moved, moved.startDate, moved.endDate);
    }
  }
  out.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  return out;
}
