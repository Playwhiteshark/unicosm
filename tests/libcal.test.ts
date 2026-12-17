import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import {
  freeBlocks,
  libcalAvailability,
  libcalGridBody,
  libcalLocations,
  LibCalUnavailableError,
  LIBCAL_DEFAULT_USER_AGENT,
  LIBCAL_GRID_PATH,
  parseLibCalGrid,
  parseLibCalSpacesPage,
  type FetchLike,
  type LibCalRoom,
  type LibCalSlot,
} from "../src/library/libcal.js";

const BASE = "https://calendars.example.edu";
const roomsHtml = fs.readFileSync(new URL("./fixtures/libcal-spaces-rooms.html", import.meta.url), "utf8");
const seatsHtml = fs.readFileSync(new URL("./fixtures/libcal-spaces-seats.html", import.meta.url), "utf8");
const gridText = fs.readFileSync(new URL("./fixtures/libcal-grid.json", import.meta.url), "utf8");

const BOOKING_PATH = /\/(spaces\/availability\/booking|spaces\/availability\/grid\/pre-create|r\/)|checkout|reserve/i;

interface Call { url: string; init: RequestInit }

function recorder(respond: (url: string, init: RequestInit, index: number) => Response) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init = {}) => {
    calls.push({ url, init });
    return respond(url, init, calls.length - 1);
  };
  return { calls, fetchImpl };
}

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=UTF-8" } });

function slot(itemId: number, start: string, end: string, taken = false) {
  return { start, end, itemId, checksum: "00000000000000000000000000000000", ...(taken ? { className: "s-lc-eq-checkout" } : {}) };
}

test("parses a room group's spaces page: location, groups, rooms and other locations", () => {
  const location = parseLibCalSpacesPage(roomsHtml, BASE);
  assert.equal(location.lid, 102);
  assert.equal(location.name, "Example Science Library");
  assert.equal(location.gid, 2002);
  assert.equal(location.seatBooking, false);
  assert.deepEqual(location.groups, [{ gid: 2001, name: "Single Study Pods" }, { gid: 2002, name: "Group Study" }]);
  assert.deepEqual(location.otherLocations, [{ lid: 101, name: "Example Arts Library" }, { lid: 103, name: "Example Hub & Annex (Group Study)" }]);

  assert.equal(location.rooms.length, 3, "a resource without a title is skipped");
  assert.deepEqual(location.rooms[0], {
    itemId: 9001,
    eid: 9001,
    kind: "space",
    name: "Alpha Group Room (Capacity 4)",
    capacity: 4,
    gid: 2002,
    group: "Group Study",
    url: `${BASE}/space/9001`,
  });
  assert.equal(location.rooms[1]?.name, "Beta Room (B02) (Capacity 6)");
  // capacity: 0 falls back to the "(Capacity n)" in the title; a non-LibCal url is rebuilt.
  assert.equal(location.rooms[2]?.capacity, 8);
  assert.equal(location.rooms[2]?.url, `${BASE}/space/9003`);
});

test("parses a seat group's page: itemId is the seat id, eids can repeat, capacity omitted", () => {
  const location = parseLibCalSpacesPage(seatsHtml, `${BASE}/`);
  assert.equal(location.gid, 2001);
  assert.equal(location.seatBooking, true);
  assert.deepEqual(location.otherLocations, [{ lid: 101, name: "Example Arts Library" }]);
  assert.deepEqual(location.rooms, [
    { itemId: 5101, eid: 700, seatId: 5101, kind: "seat", name: "Study Pod A", gid: 2001, group: "Single Study Pods", url: `${BASE}/seat/5101` },
    { itemId: 5102, eid: 700, seatId: 5102, kind: "seat", name: "Study Pod B: Desk 'North'", gid: 2001, group: "Single Study Pods", url: `${BASE}/seat/5102` },
  ]);
});

test("libcalLocations sends one GET with the caller's User-Agent", async () => {
  const { calls, fetchImpl } = recorder(() => html(roomsHtml));
  const location = await libcalLocations({ baseUrl: BASE, lid: 102, gid: 2002, fetchImpl, userAgent: "Test/1.0" });
  assert.equal(location.rooms.length, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, `${BASE}/spaces?lid=102&gid=2002`);
  assert.equal(calls[0]?.init.method, "GET");
  assert.equal(calls[0]?.init.redirect, "manual");
  assert.equal((calls[0]?.init.headers as Record<string, string>)["User-Agent"], "Test/1.0");
});

test("parses grid slots, drops checksums and malformed slots", () => {
  const parsed = parseLibCalGrid(JSON.parse(gridText));
  assert.equal(parsed.windowEnd, false);
  assert.equal(parsed.slots.length, 16);
  assert.deepEqual(parsed.slots[0], { itemId: 9001, start: "2030-01-07 09:00:00", end: "2030-01-07 09:30:00", available: true });
  assert.deepEqual(parsed.slots[2], { itemId: 9001, start: "2030-01-07 10:00:00", end: "2030-01-07 10:30:00", available: false, status: "s-lc-eq-checkout" });
  assert.ok(!JSON.stringify(parsed).includes("checksum"));
  assert.ok(!JSON.stringify(parsed).includes("0000000000000000"));
});

test("libcalAvailability posts one read-only grid request with the referer and form body", async () => {
  const { calls, fetchImpl } = recorder(() => new Response(gridText, { status: 200, headers: { "Content-Type": "application/json" } }));
  const rooms = parseLibCalSpacesPage(roomsHtml, BASE).rooms;
  const result = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", rooms, fetchImpl });
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.url, `${BASE}${LIBCAL_GRID_PATH}`);
  assert.equal(call.init.method, "POST");
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers.Referer, `${BASE}/spaces?lid=102`);
  assert.equal(headers["User-Agent"], LIBCAL_DEFAULT_USER_AGENT);
  assert.equal(String(call.init.body), "lid=102&gid=2002&eid=-1&seat=0&seatId=0&zone=0&start=2030-01-07&end=2030-01-08&pageIndex=0&pageSize=18");
  assert.equal(result.start, "2030-01-07");
  assert.equal(result.end, "2030-01-08");
  assert.equal(result.seat, false);
  assert.equal(result.complete, true);
  assert.equal(result.pages, 1);
  assert.equal(result.slots.length, 16);
});

test("seat groups send seat=1 and page through items until a short page", async () => {
  const seats: LibCalRoom[] = Array.from({ length: 40 }, (_, index) => ({
    itemId: 6000 + index, eid: 700, seatId: 6000 + index, kind: "seat", name: `Desk ${index + 1}`, gid: 2001, url: `${BASE}/seat/${6000 + index}`,
  }));
  const { calls, fetchImpl } = recorder((_url, init) => {
    const body = new URLSearchParams(String(init.body));
    const pageIndex = Number(body.get("pageIndex"));
    const pageSize = Number(body.get("pageSize"));
    const page = seats.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize);
    return json({ slots: page.map((seat) => slot(seat.itemId, "2030-01-07 09:00:00", "2030-01-07 09:30:00")), bookings: [], isPreCreatedBooking: false, windowEnd: false });
  });
  const result = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", days: 2, fetchImpl });
  assert.deepEqual(calls.map((call) => new URLSearchParams(String(call.init.body)).get("pageIndex")), ["0", "1", "2"]);
  assert.ok(calls.every((call) => new URLSearchParams(String(call.init.body)).get("seat") === "0"), "without rooms or seat, seat defaults to 0");
  assert.equal(new URLSearchParams(String(calls[0]!.init.body)).get("end"), "2030-01-09");
  assert.equal(result.slots.length, 40);
  assert.equal(result.complete, true);
  assert.equal(result.pages, 3);
  assert.equal(result.seat, false);
  assert.equal(result.windowEnd, false);

  const withRooms = recorder((_url, init) => {
    const body = new URLSearchParams(String(init.body));
    const pageIndex = Number(body.get("pageIndex"));
    const page = seats.slice(pageIndex * 18, (pageIndex + 1) * 18);
    return json({ slots: page.map((seat) => slot(seat.itemId, "2030-01-07 09:00:00", "2030-01-07 09:30:00")) });
  });
  const inferred = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", rooms: seats, fetchImpl: withRooms.fetchImpl, maxPages: 2 });
  assert.ok(withRooms.calls.every((call) => new URLSearchParams(String(call.init.body)).get("seat") === "1"));
  assert.equal(withRooms.calls.length, 2);
  assert.equal(inferred.complete, false, "the page cap stopped before all 40 seats were seen");
  assert.equal(inferred.pages, 2);
  assert.equal(inferred.seat, true);
  assert.deepEqual(inferred.slots.map((s) => s.itemId), seats.slice(0, 36).map((seat) => seat.itemId));
});

test("a server that ignores paging is not asked forever", async () => {
  const many = Array.from({ length: 25 }, (_, index) => slot(100 + index, "2030-01-07 09:00:00", "2030-01-07 09:30:00"));
  const { calls, fetchImpl } = recorder(() => json({ slots: many }));
  const result = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", fetchImpl });
  assert.equal(calls.length, 2, "the second page added no new items");
  assert.equal(result.slots.length, 25, "duplicate slots from the repeated page are dropped");
  assert.equal(result.complete, true);
});

test("freeBlocks merges contiguous free slots and splits around taken ones", () => {
  const rooms = parseLibCalSpacesPage(roomsHtml, BASE).rooms;
  const { slots } = parseLibCalGrid(JSON.parse(gridText));
  const blocks = freeBlocks(slots, rooms);
  assert.deepEqual(blocks.map((block) => `${block.room.split(" ")[0]} ${block.start}-${block.end} ${block.minutes}`), [
    "Alpha 09:00-10:00 60",
    "Beta 09:30-10:30 60",
    "Alpha 10:30-12:00 90",
    "Beta 23:30-24:00 30",
  ]);
  assert.deepEqual(blocks[0], {
    room: "Alpha Group Room (Capacity 4)",
    itemId: 9001,
    eid: 9001,
    kind: "space",
    capacity: 4,
    gid: 2002,
    date: "2030-01-07",
    start: "09:00",
    end: "10:00",
    minutes: 60,
    bookUrl: `${BASE}/space/9001`,
  });
  assert.ok(!blocks.some((block) => block.itemId === 9003), "a room with no free time is omitted");
  assert.ok(!blocks.some((block) => block.itemId === 4242), "slots for unknown items are ignored");
});

test("freeBlocks applies from/to (whole slots), minCapacity and minMinutes", () => {
  const rooms = parseLibCalSpacesPage(roomsHtml, BASE).rooms;
  const { slots } = parseLibCalGrid(JSON.parse(gridText));
  const window = freeBlocks(slots, rooms, { from: "09:15", to: "11:30" });
  assert.deepEqual(window.map((block) => `${block.itemId} ${block.start}-${block.end}`), [
    "9001 09:30-10:00",
    "9002 09:30-10:30",
    "9001 10:30-11:30",
  ]);
  const big = freeBlocks(slots, rooms, { minCapacity: 5 });
  assert.ok(big.every((block) => block.itemId === 9002));
  const long = freeBlocks(slots, rooms, { minMinutes: 90 });
  assert.deepEqual(long.map((block) => `${block.itemId} ${block.start}-${block.end}`), ["9001 10:30-12:00"]);
  assert.throws(() => freeBlocks(slots, rooms, { from: "9am" }), RangeError);
});

test("freeBlocks keeps days apart and treats seats without capacity as one place", () => {
  const seat: LibCalRoom = { itemId: 5101, eid: 700, seatId: 5101, kind: "seat", name: "Study Pod A", gid: 2001, url: `${BASE}/seat/5101` };
  const slots: LibCalSlot[] = [
    { itemId: 5101, start: "2030-01-07 23:30:00", end: "2030-01-08 00:00:00", available: true },
    { itemId: 5101, start: "2030-01-08 00:00:00", end: "2030-01-08 00:30:00", available: true },
  ];
  const blocks = freeBlocks(slots, [seat], { minCapacity: 1 });
  assert.deepEqual(blocks.map((block) => `${block.date} ${block.start}-${block.end}`), ["2030-01-07 23:30-24:00", "2030-01-08 00:00-00:30"]);
  assert.equal(blocks[0]?.bookUrl, `${BASE}/seat/5101`);
  assert.equal(blocks[0]?.capacity, undefined);
  assert.equal(freeBlocks(slots, [seat], { minCapacity: 2 }).length, 0);
});

test("403 and 429 throw LibCalUnavailableError without retrying", async () => {
  for (const status of [403, 429]) {
    const { calls, fetchImpl } = recorder(() => html("<html><body>Access denied</body></html>", status));
    await assert.rejects(
      libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", fetchImpl }),
      (error: unknown) => error instanceof LibCalUnavailableError && error.status === status && /HTTP/.test(error.message),
    );
    assert.equal(calls.length, 1);
  }
  const { fetchImpl } = recorder(() => html("blocked", 403));
  await assert.rejects(libcalLocations({ baseUrl: BASE, lid: 102, fetchImpl }), LibCalUnavailableError);
});

test("HTML where JSON is expected, redirects and non-LibCal pages throw LibCalUnavailableError", async () => {
  const challenge = recorder(() => html("<!DOCTYPE html><html><title>Just a moment...</title></html>"));
  await assert.rejects(
    libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", fetchImpl: challenge.fetchImpl }),
    (error: unknown) => error instanceof LibCalUnavailableError && /HTML instead of JSON/.test(error.message),
  );
  const mislabelled = recorder(() => new Response("<html></html>", { status: 200, headers: { "Content-Type": "application/json" } }));
  await assert.rejects(libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", fetchImpl: mislabelled.fetchImpl }), LibCalUnavailableError);
  const notJson = recorder(() => new Response("{oops", { status: 200, headers: { "Content-Type": "application/json" } }));
  await assert.rejects(libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", fetchImpl: notJson.fetchImpl }), LibCalUnavailableError);
  const redirect = recorder(() => new Response(null, { status: 302, headers: { Location: "https://sso.example.edu/login" } }));
  await assert.rejects(libcalLocations({ baseUrl: BASE, lid: 102, fetchImpl: redirect.fetchImpl }), LibCalUnavailableError);
  const other = recorder(() => html("<html><body>Maintenance</body></html>"));
  await assert.rejects(libcalLocations({ baseUrl: BASE, lid: 102, fetchImpl: other.fetchImpl }), LibCalUnavailableError);
});

test("no request ever goes to a booking path, and inputs are validated", async () => {
  const { calls, fetchImpl } = recorder((url) => (url.includes(LIBCAL_GRID_PATH) ? new Response(gridText, { status: 200, headers: { "Content-Type": "application/json" } }) : html(roomsHtml)));
  const location = await libcalLocations({ baseUrl: BASE, lid: 102, fetchImpl });
  const availability = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", days: 3, rooms: location.rooms, fetchImpl });
  freeBlocks(availability.slots, location.rooms);
  assert.deepEqual(calls.map((call) => `${call.init.method} ${new URL(call.url).pathname}`), ["GET /spaces", `POST ${LIBCAL_GRID_PATH}`]);
  for (const call of calls) {
    const url = new URL(call.url);
    assert.equal(url.origin, BASE);
    assert.ok(["/spaces", LIBCAL_GRID_PATH].includes(url.pathname), url.pathname);
    assert.ok(!BOOKING_PATH.test(call.url), call.url);
    assert.ok(!String(call.init.body ?? "").includes("checksum"));
    assert.ok(!String(call.init.body ?? "").includes("bookings"));
  }
  assert.ok(!libcalGridBody({ lid: 1, gid: 2, seat: false, start: "2030-01-07", end: "2030-01-08", pageIndex: 0 }).includes("checksum"));

  await assert.rejects(libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-02-30", fetchImpl }), RangeError);
  await assert.rejects(libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", days: 4, fetchImpl }), RangeError);
  await assert.rejects(libcalAvailability({ baseUrl: BASE, lid: 0, gid: 2002, date: "2030-01-07", fetchImpl }), RangeError);
  await assert.rejects(libcalLocations({ baseUrl: "http://calendars.example.edu", lid: 102, fetchImpl }), /https/);
  await assert.rejects(libcalLocations({ baseUrl: `${BASE}?x=1`, lid: 102, fetchImpl }), /query/);
});

test("windowEnd from any grid page survives paging, including an intermediate page", async () => {
  // Three full seat pages: only the middle one says the booking window ends.
  const desks = (page: number) => Array.from({ length: page < 2 ? 18 : 4 }, (_, index) => slot(7000 + page * 18 + index, "2030-01-07 09:00:00", "2030-01-07 09:30:00"));
  const { calls, fetchImpl } = recorder((_url, init) => {
    const pageIndex = Number(new URLSearchParams(String(init.body)).get("pageIndex"));
    return json({ slots: desks(pageIndex), windowEnd: pageIndex === 1 });
  });
  const result = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", fetchImpl });
  assert.equal(calls.length, 3);
  assert.equal(result.pages, 3);
  assert.equal(result.windowEnd, true, "a later page without windowEnd does not clear it");
  assert.equal(result.complete, true);
  assert.equal(result.slots.length, 18 + 18 + 4);

  const firstOnly = recorder(() => json({ slots: [slot(9001, "2030-01-07 09:00:00", "2030-01-07 09:30:00")], windowEnd: true }));
  const single = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", fetchImpl: firstOnly.fetchImpl });
  assert.equal(single.windowEnd, true);
  assert.equal(single.pages, 1);

  const never = recorder(() => json({ slots: [slot(9001, "2030-01-07 09:00:00", "2030-01-07 09:30:00")], windowEnd: "true" }));
  assert.equal((await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2002, date: "2030-01-07", fetchImpl: never.fetchImpl })).windowEnd, false, "only a real true counts");
});

test("a full page that brings in every expected room ends the loop as complete", async () => {
  // Exactly one full page (18 seats): without the all-rooms check the client would ask for a second page.
  const seats: LibCalRoom[] = Array.from({ length: 18 }, (_, index) => ({
    itemId: 8000 + index, eid: 700, seatId: 8000 + index, kind: "seat", name: `Desk ${index + 1}`, gid: 2001, url: `${BASE}/seat/${8000 + index}`,
  }));
  const fullPage = () => json({ slots: seats.map((seat) => slot(seat.itemId, "2030-01-07 09:00:00", "2030-01-07 09:30:00")) });
  const { calls, fetchImpl } = recorder(fullPage);
  const result = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", rooms: seats, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(result.pages, 1);
  assert.equal(result.complete, true);
  assert.equal(result.slots.length, 18);

  // With maxPages 1 the all-rooms check is the only thing that can mark it complete.
  const capped = recorder(fullPage);
  const one = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", rooms: seats, fetchImpl: capped.fetchImpl, maxPages: 1 });
  assert.equal(one.complete, true);

  // Rooms from another group are not expected: the same full page is then not known to be everything.
  const otherGroup = recorder(fullPage);
  const unknown = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", rooms: seats.map((seat) => ({ ...seat, gid: 2002 })), fetchImpl: otherGroup.fetchImpl, maxPages: 1 });
  assert.equal(unknown.complete, false);
});

test("hitting maxPages while pages are still full leaves complete false", async () => {
  let next = 0;
  const { calls, fetchImpl } = recorder(() => json({ slots: Array.from({ length: 18 }, () => slot(10_000 + next++, "2030-01-07 09:00:00", "2030-01-07 09:30:00")) }));
  const result = await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", fetchImpl, maxPages: 3 });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => new URLSearchParams(String(call.init.body)).get("pageIndex")), ["0", "1", "2"]);
  assert.equal(result.pages, 3);
  assert.equal(result.complete, false);
  assert.equal(result.slots.length, 54);

  // The default cap is 5 pages, and maxPages above 10 is held to 10.
  next = 0;
  const byDefault = recorder(() => json({ slots: Array.from({ length: 18 }, () => slot(20_000 + next++, "2030-01-07 09:00:00", "2030-01-07 09:30:00")) }));
  assert.equal((await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", fetchImpl: byDefault.fetchImpl })).pages, 5);
  const huge = recorder(() => json({ slots: Array.from({ length: 18 }, () => slot(30_000 + next++, "2030-01-07 09:00:00", "2030-01-07 09:30:00")) }));
  assert.equal((await libcalAvailability({ baseUrl: BASE, lid: 102, gid: 2001, date: "2030-01-07", fetchImpl: huge.fetchImpl, maxPages: 50 })).pages, 10);
});
