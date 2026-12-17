import assert from "node:assert/strict";
import { test } from "node:test";

import { expandCalendar, zonedToUtc } from "../src/timetable/ical.js";
import { classify, normalizeFeedUrl, redactFeedUrl, TimetableService, timetableEventsInput, timetableNextInput, type TimetableCache } from "../src/timetable/service.js";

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
