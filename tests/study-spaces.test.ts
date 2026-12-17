import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import type { FetchLike } from "../src/library/libcal.js";
import { StudySpacesService, studySpacesInput, type StudySpacesProfile } from "../src/library/study-spaces.js";

const roomsHtml = fs.readFileSync(new URL("./fixtures/libcal-spaces-rooms.html", import.meta.url), "utf8");
const gridText = fs.readFileSync(new URL("./fixtures/libcal-grid.json", import.meta.url), "utf8");

function profile(baseUrl: string): StudySpacesProfile {
  return {
    baseUrl,
    locations: [
      { lid: 102, name: "North Library", groups: [{ gid: 2002, name: "Group rooms" }, { gid: 2003, name: "Seminar rooms" }, { gid: 2004, name: "Project rooms" }] },
      { lid: 103, name: "South Library", groups: [{ gid: 2005, name: "Group rooms" }, { gid: 2006, name: "Seminar rooms" }, { gid: 2007, name: "Project rooms" }] },
    ],
  } as StudySpacesProfile;
}

function fakeLibCal() {
  const grids: string[] = [];
  const fetchImpl: FetchLike = async (url, init = {}) => {
    if (init.method === "POST") {
      grids.push(String(init.body));
      return new Response(gridText, { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(roomsHtml, { status: 200, headers: { "Content-Type": "text/html; charset=UTF-8" } });
  };
  return { grids, fetchImpl };
}

test("on a computer, location \"all\" checks every room group in one call, in order", async () => {
  const { grids, fetchImpl } = fakeLibCal();
  const service = new StudySpacesService(profile("https://all.example.edu"), { timeZone: "UTC", fetchImpl });
  const result = await service.run(studySpacesInput.parse({ location: "all", date: "2030-01-07" }));
  assert.equal(grids.length, 6);
  assert.deepEqual(result.results.map((r) => `${r.location} / ${r.space}`), [
    "North Library / Group rooms", "North Library / Seminar rooms", "North Library / Project rooms",
    "South Library / Group rooms", "South Library / Seminar rooms", "South Library / Project rooms",
  ]);
  assert.equal("skipped" in result, false);
});

test("the Worker's per-call cap checks the first groups and names the rest", async () => {
  const { grids, fetchImpl } = fakeLibCal();
  const service = new StudySpacesService(profile("https://capped.example.edu"), { timeZone: "UTC", fetchImpl, maxGroupsPerCall: 4, maxPages: 3 });
  const result = await service.run(studySpacesInput.parse({ location: "all", date: "2030-01-07" }));
  assert.equal(grids.length, 4);
  assert.equal(result.results.length, 4);
  assert.deepEqual("skipped" in result ? result.skipped : [], ["South Library / Seminar rooms", "South Library / Project rooms"]);
});

let site = 0;
const freshBase = () => `https://site${++site}.example.edu`;

test("with no location it lists places and space kinds without asking the booking site", async () => {
  const { grids, fetchImpl } = fakeLibCal();
  const p = profile(freshBase());
  p.locations[0]!.groups.push({ gid: 2010, name: "Study pods" }, { gid: 2011, name: "Group study pods" });
  const result = await new StudySpacesService(p, { timeZone: "UTC", fetchImpl }).run(studySpacesInput.parse({}));
  assert.equal(grids.length, 0);
  assert.ok("places" in result);
  assert.deepEqual(result.places[0], { location: "North Library", spaces: ["Group rooms (group)", "Seminar rooms (group)", "Project rooms (group)", "Study pods (single)", "Group study pods (group)"] });
  assert.equal(result.bookingUrl, `${p.baseUrl}/spaces`);
});

test("a location matches by part of its name (any case) or its LibCal id, and only its groups are read", async () => {
  for (const location of ["  north ", "102"]) {
    const { grids, fetchImpl } = fakeLibCal();
    const result = await new StudySpacesService(profile(freshBase()), { timeZone: "UTC", fetchImpl }).run(studySpacesInput.parse({ location, date: "2030-01-07" }));
    assert.equal(grids.length, 3);
    assert.ok("results" in result);
    assert.deepEqual([...new Set(result.results.map((r) => r.location))], ["North Library"]);
  }
  const fetchImpl = fakeLibCal().fetchImpl;
  await assert.rejects(
    new StudySpacesService(profile(freshBase()), { timeZone: "UTC", fetchImpl }).run(studySpacesInput.parse({ location: "Library of Alexandria" })),
    /No study-space location matches "Library of Alexandria"\. Places: North Library; South Library\./,
  );
});

test("kind picks group rooms or single spaces, and says when a place has none", async () => {
  const p = profile(freshBase());
  p.locations[1]!.groups.push({ gid: 2012, name: "Silent study seats" });
  const { grids, fetchImpl } = fakeLibCal();
  const service = new StudySpacesService(p, { timeZone: "UTC", fetchImpl });
  const singles = await service.run(studySpacesInput.parse({ location: "all", kind: "single", date: "2030-01-07" }));
  assert.ok("results" in singles);
  assert.deepEqual(singles.results.map((r) => r.space), ["Silent study seats"]);
  assert.equal(grids.length, 1);
  assert.equal((await service.run(studySpacesInput.parse({ location: "south", kind: "any", date: "2030-01-07" })) as { results: unknown[] }).results.length, 4);
  await assert.rejects(service.run(studySpacesInput.parse({ location: "north", kind: "single" })), /North Library has no single spaces\. Try kind "any"\./);
});

test("dates: today and tomorrow follow the university's time zone; anything else must be YYYY-MM-DD", async () => {
  const now = () => new Date("2030-01-07T23:30:00Z");
  const dayAsked = async (timeZone: string, date?: string) => {
    const { grids, fetchImpl } = fakeLibCal();
    const result = await new StudySpacesService(profile(freshBase()), { timeZone, fetchImpl, now }).run(studySpacesInput.parse({ location: "north", kind: "group", ...(date ? { date } : {}) }));
    assert.match(grids[0]!, new RegExp(`start=${(result as { date: string }).date}`));
    return (result as { date: string }).date;
  };
  assert.equal(await dayAsked("Europe/London"), "2030-01-07");
  assert.equal(await dayAsked("Asia/Tokyo"), "2030-01-08");
  assert.equal(await dayAsked("Europe/London", "Tomorrow"), "2030-01-08");
  assert.equal(await dayAsked("UTC", "2030-02-01"), "2030-02-01");
  const fetchImpl = fakeLibCal().fetchImpl;
  await assert.rejects(new StudySpacesService(profile(freshBase()), { timeZone: "UTC", fetchImpl, now }).run(studySpacesInput.parse({ location: "north", date: "next friday" })), /Couldn't read the date "next friday"/);
});

test("from, to, minimum size and length narrow the free times, and the answer says which window was asked", async () => {
  const run = async (extra: Record<string, unknown>) => {
    const { fetchImpl } = fakeLibCal();
    return await new StudySpacesService(profile(freshBase()), { timeZone: "UTC", fetchImpl }).run(studySpacesInput.parse({ location: "north", date: "2030-01-07", minMinutes: 30, ...extra })) as { between?: string; results: Array<{ space: string; free: Array<{ start: string; end: string; room: string; capacity?: number }> }> };
  };
  const all = await run({});
  const rooms = all.results.find((r) => r.space === "Group rooms")!.free;
  assert.ok(rooms.length > 0);
  assert.equal(all.between, undefined);
  const late = await run({ from: "9:30", to: "11:00" });
  assert.equal(late.between, "9:30–11:00");
  const lateRooms = late.results.find((r) => r.space === "Group rooms")!.free;
  assert.ok(lateRooms.length > 0);
  for (const block of lateRooms) assert.ok(block.start >= "09:30" && block.end <= "11:00", JSON.stringify(block));
  assert.ok(lateRooms.length < rooms.length || lateRooms.some((b, i) => b.start !== rooms[i]!.start));
  assert.equal((await run({ to: "10:00" })).between, "opening–10:00");
  const big = (await run({ minCapacity: 6 })).results.find((r) => r.space === "Group rooms")!.free;
  assert.ok(big.length > 0 && big.every((b) => (b.capacity ?? 0) >= 6));
  assert.ok(big.length < rooms.length);
});

test("one group failing is reported in problems; the others still answer, in the order asked even when they finish out of order", async () => {
  const delays = new Map([[2002, 30], [2003, 0], [2004, 15], [2005, 5]]);
  const fetchImpl: FetchLike = async (url, init = {}) => {
    const gid = Number(/gid[=:](\d+)/.exec(String(init.body ?? url))?.[1]);
    await new Promise((resolve) => setTimeout(resolve, delays.get(gid) ?? 0));
    if (init.method === "POST" && gid === 2004) return new Response("busy", { status: 429 });
    return init.method === "POST"
      ? new Response(gridText, { status: 200, headers: { "Content-Type": "application/json" } })
      : new Response(roomsHtml, { status: 200, headers: { "Content-Type": "text/html; charset=UTF-8" } });
  };
  const result = await new StudySpacesService(profile(freshBase()), { timeZone: "UTC", fetchImpl }).run(studySpacesInput.parse({ location: "all", date: "2030-01-07" })) as { results: Array<{ location: string; space: string }>; problems?: string[]; bookingUrl: string };
  assert.deepEqual(result.results.map((r) => `${r.location} / ${r.space}`), [
    "North Library / Group rooms", "North Library / Seminar rooms",
    "South Library / Group rooms", "South Library / Seminar rooms", "South Library / Project rooms",
  ]);
  assert.equal(result.problems?.length, 1);
  assert.match(result.problems![0]!, /^North Library \/ Project rooms: the booking site didn't answer normally .*check https:\/\/site\d+\.example\.edu\/spaces$/);
});

test("rooms are remembered between calls; the grid is asked again only for a new date", async () => {
  const { grids, fetchImpl } = fakeLibCal();
  let roomPages = 0;
  const counting: FetchLike = async (url, init) => { if (init?.method !== "POST") roomPages += 1; return fetchImpl(url, init); };
  const service = new StudySpacesService(profile(freshBase()), { timeZone: "UTC", fetchImpl: counting });
  await service.run(studySpacesInput.parse({ location: "north", date: "2030-01-07" }));
  await service.run(studySpacesInput.parse({ location: "north", date: "2030-01-07" }));
  assert.equal(roomPages, 3);
  assert.equal(grids.length, 3);
  await service.run(studySpacesInput.parse({ location: "north", date: "2030-01-08" }));
  assert.equal(roomPages, 3);
  assert.equal(grids.length, 6);
});

test("input checks: times are H:MM or HH:MM, sizes and lengths stay in range", () => {
  for (const ok of [{ from: "9:00" }, { to: "23:30" }, { minCapacity: 1 }, { minCapacity: 50 }, { minMinutes: 15 }, { minMinutes: 600 }]) assert.ok(studySpacesInput.safeParse(ok).success, JSON.stringify(ok));
  for (const bad of [{ from: "9" }, { from: "9:0" }, { from: "x9:00" }, { to: "10:00pm" }, { to: "123:00" }, { minCapacity: 0 }, { minCapacity: 51 }, { minMinutes: 14 }, { minMinutes: 601 }, { kind: "sofa" }]) assert.equal(studySpacesInput.safeParse(bad).success, false, JSON.stringify(bad));
  assert.equal(studySpacesInput.parse({}).kind, "group");
  assert.equal(studySpacesInput.parse({}).minMinutes, 60);
});
