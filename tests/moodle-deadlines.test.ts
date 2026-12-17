import assert from "node:assert/strict";
import { test } from "node:test";

import { TokenMoodleClient } from "../src/moodle/token-client.js";
import type { MoodleWsClient } from "../src/moodle/ws-client.js";

function fakeMoodle(total: number) {
  const calls: Array<Record<string, unknown>> = [];
  const events = Array.from({ length: total }, (_, i) => ({
    id: 1000 + i, name: `Essay ${i} is due`, activityname: `Essay &amp; notes ${i}`, modulename: "assign",
    timestart: 1_800_000_000 + i * 60, timesort: 1_800_000_000 + i * 60,
    course: { id: 7, fullname: "Example Module", shortname: "EX0001" },
    action: { name: "Add submission", actionable: true },
    url: `https://moodle.example.edu/mod/assign/view.php?id=${i}`,
  }));
  const ws = {
    call: async (fn: string, params: Record<string, unknown>) => {
      assert.equal(fn, "core_calendar_get_action_events_by_timesort");
      calls.push(params);
      const after = typeof params.aftereventid === "number" ? params.aftereventid : -1;
      const page = events.filter((e) => e.id > after).slice(0, Number(params.limitnum));
      return { events: page, ...(page.length ? { firstid: page[0]!.id, lastid: page.at(-1)!.id } : {}) };
    },
  } as unknown as MoodleWsClient;
  return { calls, client: new TokenMoodleClient(ws, { timeZone: "UTC" }) };
}

test("deadlines page past Moodle's 50 per call, in order, with entities decoded", async () => {
  const { calls, client } = fakeMoodle(120);
  const { deadlines, ...rest } = await client.deadlines(1_799_999_000_000, 1_900_000_000_000);
  assert.equal(deadlines.length, 120);
  assert.deepEqual(rest, {});
  assert.deepEqual(calls.map((c) => c.aftereventid), [undefined, 1049, 1099]);
  assert.deepEqual(calls[0], { timesortfrom: 1_799_999_000, timesortto: 1_900_000_000, limitnum: 50 });
  assert.equal(deadlines[0]!.title, "Essay & notes 0");
  assert.equal(deadlines[0]!.due, new Date(1_800_000_000_000).toISOString());
  assert.equal(deadlines[0]!.course, "EX0001");
  assert.equal(deadlines[0]!.action, "Add submission");
  assert.equal(deadlines[119]!.title, "Essay & notes 119");
});

test("a page cap (the Worker's) stops early and says the list is cut short", async () => {
  const { calls, client } = fakeMoodle(120);
  const result = await client.deadlines(0, 2_000_000_000_000, { maxPages: 2 });
  assert.equal(result.deadlines.length, 100);
  assert.equal(result.more, true);
  assert.equal(calls.length, 2);
});

test("exactly a full last page asks once more, then stops", async () => {
  const { calls, client } = fakeMoodle(100);
  const result = await client.deadlines(0, 2_000_000_000_000);
  assert.equal(result.deadlines.length, 100);
  assert.equal(result.more, undefined);
  assert.equal(calls.length, 3);
});
