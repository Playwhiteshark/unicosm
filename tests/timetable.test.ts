import assert from "node:assert/strict";
import { test } from "node:test";

import { expandCalendar, zonedToUtc } from "../src/timetable/ical.js";
import { addLocalDays, classify, defaultFeedName, normalizeFeedUrl, redactFeedUrl, TimetableService, trimOccurrences, timetableEventsInput, timetableNextInput, type TimetableCache } from "../src/timetable/service.js";

// Synthetic feed: a weekly lecture across the October clock change, one skipped week,
// one moved occurrence, a UTC event, an all-day event and a cancelled event. No VTIMEZONE,
// like many timetable exports.
const FEED = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//Timetable//EN",
  "BEGIN:VEVENT", "UID:lec-1", "DTSTART;TZID=Europe/London:20261012T090000", "DTEND;TZID=Europe/London:20261012T110000",
  "RRULE:FREQ=WEEKLY;COUNT=5", "EXDATE;TZID=Europe/London:20261019T090000",
  "SUMMARY:COMP0001 Lecture", "LOCATION:Example Building G01", "DESCRIPTION:Dr Example", "END:VEVENT",
  "BEGIN:VEVENT", "UID:lec-1", "RECURRENCE-ID;TZID=Europe/London:20261102T090000",
  "DTSTART;TZID=Europe/London:20261102T140000", "DTEND;TZID=Europe/London:20261102T160000",
  "SUMMARY:COMP0001 Lecture", "LOCATION:Other Room 2", "END:VEVENT",
  "BEGIN:VEVENT", "UID:lab-1", "DTSTART:20261013T130000Z", "DTEND:20261013T150000Z", "SUMMARY:COMP0002 Lab", "LOCATION:Lab 3", "END:VEVENT",
  "BEGIN:VEVENT", "UID:day-1", "DTSTART;VALUE=DATE:20261014", "DTEND;VALUE=DATE:20261015", "SUMMARY:Reading week", "END:VEVENT",
  "BEGIN:VEVENT", "UID:gone-1", "DTSTART:20261015T100000Z", "DTEND:20261015T110000Z", "SUMMARY:Cancelled tutorial", "STATUS:CANCELLED", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const window = { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-12-01T00:00:00Z"), defaultTimeZone: "Europe/London", source: "Timetable" };

test("converts wall-clock times in a named zone across daylight saving", () => {
  assert.equal(new Date(zonedToUtc(2026, 10, 12, 9, 0, 0, "Europe/London")).toISOString(), "2026-10-12T08:00:00.000Z");
  assert.equal(new Date(zonedToUtc(2026, 11, 2, 9, 0, 0, "Europe/London")).toISOString(), "2026-11-02T09:00:00.000Z");
});

test("expands repeats, skips EXDATEs, applies moved occurrences and drops cancelled events", () => {
  const events = expandCalendar(FEED, window);
  const lectures = events.filter((e) => e.uid === "lec-1");
  assert.deepEqual(lectures.map((e) => e.start), [
    "2026-10-12T08:00:00.000Z", // BST
    "2026-10-26T09:00:00.000Z", // GMT after the change
    "2026-11-02T14:00:00.000Z", // moved to the afternoon
    "2026-11-09T09:00:00.000Z",
  ]);
  assert.equal(lectures[2]!.location, "Other Room 2");
  assert.ok(events.some((e) => e.uid === "lab-1" && e.start === "2026-10-13T13:00:00.000Z"));
  const allDay = events.find((e) => e.uid === "day-1")!;
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.start, "2026-10-13T23:00:00.000Z");
  assert.ok(!events.some((e) => e.uid === "gone-1"));
});

test("classifies event kinds and module codes", () => {
  assert.deepEqual(classify("COMP0001 Lecture"), { kind: "lecture", moduleCode: "COMP0001" });
  assert.deepEqual(classify("PHAS 0012 Practical"), { kind: "lab", moduleCode: "PHAS0012" });
  assert.equal(classify("Something").kind, "event");
});

test("normalises webcal links and redacts the private part", () => {
  assert.equal(normalizeFeedUrl("webcal://calendar.example.edu/ical/SECRET123"), "https://calendar.example.edu/ical/SECRET123");
  assert.throws(() => normalizeFeedUrl("http://calendar.example.edu/x"));
  assert.equal(redactFeedUrl("https://calendar.example.edu/ical/SECRET123"), "calendar.example.edu/…");
});

function service(body: string | (() => Response), deadlines?: () => Promise<any>) {
  let cache: TimetableCache | undefined;
  const fetched: string[] = [];
  const svc = new TimetableService({
    feeds: async () => [{ name: "Timetable", url: "https://calendar.example.edu/ical/SECRET123", addedAt: "2026-09-01T00:00:00Z" }],
    readCache: async () => cache,
    writeCache: async (value) => { cache = value; },
    ...(deadlines ? { deadlines } : {}),
    fetchImpl: (async (url: string) => {
      fetched.push(String(url));
      return typeof body === "string" ? new Response(body, { headers: { "content-type": "text/calendar" } }) : body();
    }) as typeof fetch,
    timeZone: "Europe/London",
    now: () => new Date("2026-10-12T07:00:00Z"),
  });
  return { svc, fetched, cache: () => cache };
}

test("timetable_events answers a range, merges Moodle deadlines and caches the feed", async () => {
  const { svc, fetched } = service(FEED, async () => [{ title: "Coursework 1", due: "2026-10-14T11:00:00Z", course: "COMP0001", url: "https://moodle.example.edu/mod/assign/view.php?id=1" }]);
  const result = await svc.events(timetableEventsInput.parse({ from: "today", days: 7 }));
  assert.deepEqual(result.events.map((e) => e.kind), ["lecture", "lab", "event", "deadline"]);
  assert.equal(result.events[0]!.when, "Mon 12 Oct 2026, 09:00–11:00");
  assert.equal(result.events[0]!.location, "Example Building G01");
  const filtered = await svc.events(timetableEventsInput.parse({ from: "2026-10-12", days: 7, query: "lab" }));
  assert.deepEqual(filtered.events.map((e) => e.title), ["COMP0002 Lab"]);
  assert.equal(fetched.length, 1, "the second call uses the cache");
});

test("timetable_next finds the next matching event", async () => {
  const { svc } = service(FEED);
  const next = await svc.next(timetableNextInput.parse({ query: "comp0001 lecture", after: "2026-10-20" }));
  assert.equal(next.next?.start, "2026-10-26T09:00:00.000Z");
  assert.equal(next.after.length, 2);
});

test("an expired link is explained and Moodle deadlines still come back", async () => {
  const { svc } = service(() => new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }), async () => []);
  const result = await svc.events(timetableEventsInput.parse({}));
  assert.equal(result.count, 0);
  assert.match(result.notes!.join(" "), /didn't return a calendar/);
  assert.doesNotMatch(JSON.stringify(result), /SECRET123/);
});

test("with no feed set up, the answer says where to add one", async () => {
  const svc = new TimetableService({
    feeds: async () => [], readCache: async () => undefined, writeCache: async () => undefined,
    timeZone: "Europe/London", linkHelp: "Copy it from the timetable site.", setupHint: async () => "Open https://setup.example/x.",
  });
  const result = await svc.events(timetableEventsInput.parse({}));
  assert.match(result.notes![0]!, /No timetable calendar link is set up yet.*Copy it from the timetable site\. Open https:\/\/setup\.example\/x\./);
});

const cal = (...lines: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//Test//EN", ...lines, "END:VCALENDAR"].join("\r\n");

test("a moved occurrence only changes its own repeating event, not another one at the same time", () => {
  const ics = cal(
    "BEGIN:VEVENT", "UID:a", "DTSTART;TZID=Europe/London:20261012T090000", "DTEND;TZID=Europe/London:20261012T100000", "RRULE:FREQ=WEEKLY;COUNT=2", "SUMMARY:Module A", "END:VEVENT",
    "BEGIN:VEVENT", "UID:b", "DTSTART;TZID=Europe/London:20261012T090000", "DTEND;TZID=Europe/London:20261012T100000", "RRULE:FREQ=WEEKLY;COUNT=2", "SUMMARY:Module B", "END:VEVENT",
    "BEGIN:VEVENT", "UID:b", "RECURRENCE-ID;TZID=Europe/London:20261012T090000", "DTSTART;TZID=Europe/London:20261012T110000", "DTEND;TZID=Europe/London:20261012T120000", "SUMMARY:Module B (moved)", "END:VEVENT",
  );
  const events = expandCalendar(ics, window).map((e) => `${e.uid} ${e.start} ${e.title}`);
  assert.deepEqual(events, [
    "a 2026-10-12T08:00:00.000Z Module A",
    "b 2026-10-12T10:00:00.000Z Module B (moved)",
    "a 2026-10-19T08:00:00.000Z Module A",
    "b 2026-10-19T08:00:00.000Z Module B",
  ]);
});

test("repeats keep their own time zone when it differs from the university's, across both clock changes", () => {
  const ics = cal("BEGIN:VEVENT", "UID:ny", "DTSTART;TZID=America/New_York:20261026T090000", "DTEND;TZID=America/New_York:20261026T100000", "RRULE:FREQ=WEEKLY;COUNT=2", "SUMMARY:Guest lecture", "END:VEVENT");
  // New York changes clocks on 1 Nov 2026, a week after London.
  assert.deepEqual(expandCalendar(ics, window).map((e) => [e.start, e.end]), [
    ["2026-10-26T13:00:00.000Z", "2026-10-26T14:00:00.000Z"],
    ["2026-11-02T14:00:00.000Z", "2026-11-02T15:00:00.000Z"],
  ]);
});

test("an occurrence moved out of the window doesn't hide the weeks after it; one moved into the window appears", () => {
  const ics = cal(
    "BEGIN:VEVENT", "UID:w", "DTSTART;TZID=Europe/London:20261005T090000", "DTEND;TZID=Europe/London:20261005T100000", "RRULE:FREQ=WEEKLY;COUNT=6", "SUMMARY:Weekly", "END:VEVENT",
    // week 2 moved far ahead, past the window's end
    "BEGIN:VEVENT", "UID:w", "RECURRENCE-ID;TZID=Europe/London:20261012T090000", "DTSTART;TZID=Europe/London:20261204T090000", "DTEND;TZID=Europe/London:20261204T100000", "SUMMARY:Weekly (moved later)", "END:VEVENT",
    // week 6 (9 Nov, after the window) brought forward into it
    "BEGIN:VEVENT", "UID:w", "RECURRENCE-ID;TZID=Europe/London:20261109T090000", "DTSTART;TZID=Europe/London:20261023T150000", "DTEND;TZID=Europe/London:20261023T160000", "SUMMARY:Weekly (brought forward)", "END:VEVENT",
  );
  const events = expandCalendar(ics, { ...window, to: new Date("2026-10-27T00:00:00Z") }).map((e) => `${e.start} ${e.title}`);
  assert.deepEqual(events, [
    "2026-10-05T08:00:00.000Z Weekly",
    "2026-10-19T08:00:00.000Z Weekly",
    "2026-10-23T14:00:00.000Z Weekly (brought forward)",
    "2026-10-26T09:00:00.000Z Weekly",
  ]);
});

test("a private calendar address never reaches an answer, whatever the network or the parser says", async () => {
  const secret = "https://calendar.example.edu/ical/SECRET123";
  const networkFailure = service(() => { throw new TypeError(`fetch failed: connect ECONNREFUSED for ${secret}`); });
  const garbled = service("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:SECRET123-not-a-date\r\nSUMMARY:x");
  for (const { svc } of [networkFailure, garbled]) {
    const result = await svc.events(timetableEventsInput.parse({}));
    assert.doesNotMatch(JSON.stringify(result), /SECRET123/);
    assert.match(result.notes!.join(" "), /calendar\.example\.edu\/…/);
    assert.doesNotMatch(JSON.stringify(await svc.status()), /SECRET123/);
  }
  assert.throws(() => normalizeFeedUrl("https://me:pw@calendar.example.edu/feed.ics"), /without a username or password/);
  assert.throws(() => normalizeFeedUrl("not a link"), /isn't a link/);
});

test("a day is a calendar day: ranges keep local midnight across the clock change", async () => {
  const { svc } = service(FEED);
  const autumn = await svc.events(timetableEventsInput.parse({ from: "2026-10-25", days: 1 }));
  assert.equal(autumn.range.to, "2026-10-26T00:00:00.000Z"); // 25 Oct is 25 hours long in London
  const spring = await svc.events(timetableEventsInput.parse({ from: "2027-03-28", days: 1 }));
  assert.equal(spring.range.to, "2027-03-28T23:00:00.000Z"); // 28 Mar is 23 hours long
  assert.equal(addLocalDays(new Date("2026-10-24T08:30:00Z"), 2, "Europe/London").toISOString(), "2026-10-26T09:30:00.000Z");
});

test("Moodle deadlines outside the asked range are left out (Moodle includes the range's end), and a cut-short list says so", async () => {
  const deadlines = [
    { title: "At the start", due: "2026-10-12T00:00:00.000Z" },
    { title: "Exactly at the end", due: "2026-10-12T23:00:00.000Z" },
  ];
  const { svc } = service(FEED, async () => ({ deadlines, more: true }));
  const result = await svc.events(timetableEventsInput.parse({ from: "2026-10-12", to: "2026-10-13", query: "" }));
  // London midnight 12 Oct is 23:00 UTC on the 11th, so the range is [11 Oct 23:00Z, 12 Oct 23:00Z).
  assert.deepEqual(result.events.filter((e) => e.kind === "deadline").map((e) => e.title), ["At the start"]);
  const day = await svc.events(timetableEventsInput.parse({ from: "2026-10-11T23:00:00Z", to: "2026-10-12T23:00:00Z" }));
  assert.deepEqual(day.events.filter((e) => e.kind === "deadline").map((e) => e.title), ["At the start"]);
  assert.match(day.notes!.join(" "), /Only the first 2 Moodle deadlines in this range are listed/);
});

test("new calendars get a name no saved one has", () => {
  assert.equal(defaultFeedName([]), "Timetable");
  assert.equal(defaultFeedName([{ name: "Timetable" }]), "Calendar 2");
  assert.equal(defaultFeedName([{ name: "Timetable" }, { name: "Calendar 3" }]), "Calendar 2");
  assert.equal(defaultFeedName([{ name: "Calendar 2" }, { name: "Timetable" }, { name: "Calendar 3" }]), "Calendar 4");
});

test("past events go first when the cache is full, and the cache then claims only what it kept", () => {
  const occ = (startIso: string, minutes = 60) => ({ start: startIso, end: new Date(Date.parse(startIso) + minutes * 60_000).toISOString(), allDay: false, title: startIso, uid: startIso, source: "t" });
  const hours = (n: number) => Array.from({ length: n }, (_, i) => occ(new Date(Date.UTC(2026, 9, 1) + i * 3_600_000).toISOString()));
  const all = hours(10); // 1 Oct 00:00 … 09:00
  const now = Date.parse("2026-10-01T04:30:00Z");
  const from = Date.parse("2026-09-01T00:00:00Z");
  const to = Date.parse("2026-12-01T00:00:00Z");
  assert.deepEqual(trimOccurrences(all, now, from, to, 20), { occurrences: all, from, to });
  const kept = trimOccurrences(all, now, from, to, 7);
  assert.deepEqual(kept.occurrences.map((o) => o.start.slice(11, 13)), ["03", "04", "05", "06", "07", "08", "09"]);
  assert.equal(new Date(kept.from).toISOString(), "2026-10-01T03:00:00.000Z");
  assert.equal(kept.to, to);
  const tight = trimOccurrences(all, now, from, to, 3);
  assert.deepEqual(tight.occurrences.map((o) => o.start.slice(11, 13)), ["04", "05", "06"]);
  assert.equal(new Date(tight.to).toISOString(), "2026-10-01T07:00:00.000Z");
  assert.equal(new Date(tight.from).toISOString(), "2026-10-01T04:00:00.000Z");
});
