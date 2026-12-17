/**
 * Springshare LibCal study-space availability (read-only).
 *
 * Two endpoints, both public and unauthenticated:
 *   GET  <base>/spaces?lid=<lid>[&gid=<gid>]   HTML page for one location and one
 *        category ("group"). It holds a <select id="lid"> of all locations, a
 *        <select id="gid"> of the location's groups (value 0 = "Show All"), a
 *        `var springyPage = { locationId, groupId, isSeatBooking, pageSize, ... }`
 *        literal and one `resources.push({...});` literal per bookable item of the
 *        shown group only. Without gid the location's first group is shown; gid=0
 *        shows a landing page with no resources.
 *        Space groups (rooms) look like
 *          { id: "eid_18415", title: "Room A (Capacity 4)", url: "/space/18415",
 *            eid: 18415, gid: 5421, lid: 692, grouping: "Group Study", gtype: 2,
 *            capacity: 4, ... }
 *        Seat groups (desks, pods) use single quotes and carry a seatId; several seats
 *        can share one eid:
 *          { id: 'eid_158331', title: 'Pod A', url: '/seat/158331', eid: 18411,
 *            seatId: 158331, gid: 5420, lid: 692, grouping: 'Pods', capacity: 0, ... }
 *   POST <base>/spaces/availability/grid  (form-encoded) answers JSON
 *          { slots: [{ start: "YYYY-MM-DD HH:MM:SS", end, itemId, checksum, className? }],
 *            bookings: [], isPreCreatedBooking: false, windowEnd: false }
 *        `itemId` is the resource's `id` number: the seatId in seat groups (send
 *        seat=1), the eid in space groups (seat=0). A slot with no className is free;
 *        any className (e.g. "s-lc-eq-checkout") means taken or unavailable. `end`
 *        is exclusive; a day's last slot can end at the next day's 00:00:00. Times
 *        are the library's local time.
 *        Paging: in seat groups pageSize (18 on the page) limits the number of items
 *        per response, in the page's resource order, and pageIndex selects the page.
 *        Space groups were seen to return every room whatever the paging.
 *
 * Read-only by construction: the only paths ever requested are LIBCAL_SPACES_PATH
 * and LIBCAL_GRID_PATH. Booking endpoints (/spaces/availability/booking/add,
 * /spaces/availability/grid/pre-create, /r/*) are never called, and slot
 * `checksum` values (booking tokens) are dropped while parsing.
 *
 * Runtime-agnostic: no Node or MCP imports; the caller may pass `fetch`, so the
 * same code runs in the Node connector and in a Cloudflare Worker. No retries and
 * no caching here: the caller caches (some LibCal sites' robots.txt, UCL's included, has Disallow: / and Crawl-delay 10, so Unicosm fetches only when the student asks, caches, and never crawls).
 */

import { cleanText } from "./syracuse.js";

export const LIBCAL_SPACES_PATH = "/spaces";
export const LIBCAL_GRID_PATH = "/spaces/availability/grid";
export const LIBCAL_DEFAULT_USER_AGENT = "Unicosm/0.2 (personal study assistant)";
/** Items per grid page, as LibCal's own page asks for. */
export const LIBCAL_PAGE_SIZE = 18;
export const LIBCAL_MAX_DAYS = 3;
export const LIBCAL_DEFAULT_MAX_PAGES = 5;
export const LIBCAL_MAX_PAGES = 10;

const ALLOWED_PATHS = new Set([LIBCAL_SPACES_PATH, LIBCAL_GRID_PATH]);
const MAX_RESPONSE_CHARS = 5_000_000;
const MAX_NAME_CHARS = 200;
const MAX_ROOMS = 1_000;
const MAX_LOCATIONS = 200;
const MAX_GROUPS = 100;
const MAX_SLOTS = 50_000;
const DEFAULT_TIMEOUT_MS = 20_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** LibCal answered with something other than the expected page or JSON (HTTP error, bot check, redirect). */
export class LibCalUnavailableError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "LibCalUnavailableError";
    this.status = status;
  }
}

export interface LibCalGroup {
  gid: number;
  name: string;
}

export interface LibCalLocationRef {
  lid: number;
  name: string;
}

export interface LibCalRoom {
  /** The key availability slots use (`itemId`): the seatId for seats, the eid for rooms. */
  itemId: number;
  eid: number;
  /** Present for seat-booked items (desks, pods); several seats can share one eid. */
  seatId?: number;
  kind: "space" | "seat";
  name: string;
  /** Room capacity; omitted when LibCal gives none (seats report 0). */
  capacity?: number;
  gid: number;
  /** The group's name, e.g. "Group Study". */
  group?: string;
  /** Absolute address of the item's public page (<base>/space/<eid> or <base>/seat/<seatId>). */
  url: string;
}

export interface LibCalLocation {
  lid: number;
  name?: string;
  /** The group whose rooms are listed (LibCal shows one group per page). */
  gid?: number;
  /** Whether that group is booked per seat (grid requests need seat=1). */
  seatBooking?: boolean;
  groups: LibCalGroup[];
  rooms: LibCalRoom[];
  otherLocations: LibCalLocationRef[];
}

export interface LibCalSlot {
  itemId: number;
  /** "YYYY-MM-DD HH:MM:SS", library local time. */
  start: string;
  /** Exclusive; can be the next day's "00:00:00". */
  end: string;
  available: boolean;
  /** LibCal's class for an unavailable slot, e.g. "s-lc-eq-checkout". */
  status?: string;
}

export interface LibCalAvailability {
  lid: number;
  gid: number;
  /** First date (inclusive) and end date (exclusive), YYYY-MM-DD. */
  start: string;
  end: string;
  seat: boolean;
  slots: LibCalSlot[];
  /** LibCal reports the requested range reaches past its bookable window. */
  windowEnd: boolean;
  pages: number;
  /** False when the page cap stopped paging before every item was seen. */
  complete: boolean;
}

export interface LibCalFreeBlock {
  room: string;
  itemId: number;
  eid: number;
  kind: "space" | "seat";
  capacity?: number;
  gid: number;
  date: string;
  /** "HH:MM"; end can be "24:00". */
  start: string;
  end: string;
  minutes: number;
  /** The item's public LibCal page, where the student books it themselves. */
  bookUrl: string;
}

interface BaseOptions {
  /** LibCal address, e.g. "https://library-calendars.example.edu" (https only). */
  baseUrl: string;
  lid: number;
  fetchImpl?: FetchLike;
  userAgent?: string;
  signal?: AbortSignal;
}

export interface LibCalLocationsOptions extends BaseOptions {
  /** Group to list rooms for; default is the location's first group. */
  gid?: number;
}

export interface LibCalAvailabilityOptions extends BaseOptions {
  gid: number;
  /** YYYY-MM-DD, library local date. */
  date: string;
  /** 1-3 days from `date`. Default 1. */
  days?: number;
  /** Seat-booked group (seat=1). Default: inferred from `rooms`, else false. */
  seat?: boolean;
  /** The group's rooms from libcalLocations, used to infer `seat` and to know when paging is done. */
  rooms?: LibCalRoom[];
  /** Cap on grid pages fetched. Default 5, at most 10. */
  maxPages?: number;
}

export interface FreeBlockFilter {
  /** "HH:MM": only slots starting at or after this time. */
  from?: string;
  /** "HH:MM": only slots ending at or before this time. */
  to?: string;
  /** Rooms with at least this capacity; rooms without a capacity count as 1. */
  minCapacity?: number;
  /** Drop blocks shorter than this. */
  minMinutes?: number;
}

/** The validated LibCal origin and path prefix, without a trailing slash. */
export function libcalBase(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("LibCal address is not a valid URL.");
  }
  if (url.protocol !== "https:") throw new Error("LibCal address must use https://.");
  if (url.search || url.hash) throw new Error("LibCal address must not contain a query or fragment.");
  if (url.username || url.password) throw new Error("LibCal address must not contain credentials.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function libcalSpacesUrl(baseUrl: string, lid: number, gid?: number): string {
  const params = new URLSearchParams({ lid: String(positiveId(lid, "lid")) });
  if (gid !== undefined) params.set("gid", String(nonNegativeId(gid, "gid")));
  return `${libcalBase(baseUrl)}${LIBCAL_SPACES_PATH}?${params.toString()}`;
}

/** Form body for one grid page. Never includes bookings, filters or a checksum. */
export function libcalGridBody(input: { lid: number; gid: number; seat: boolean; start: string; end: string; pageIndex: number; pageSize?: number }): string {
  return new URLSearchParams({
    lid: String(input.lid),
    gid: String(input.gid),
    eid: "-1",
    seat: input.seat ? "1" : "0",
    seatId: "0",
    zone: "0",
    start: input.start,
    end: input.end,
    pageIndex: String(input.pageIndex),
    pageSize: String(input.pageSize ?? LIBCAL_PAGE_SIZE),
  }).toString();
}

/** Parse a /spaces page into the location, its groups, the shown group's rooms and the other locations. */
export function parseLibCalSpacesPage(html: string, baseUrl: string, requestedLid?: number): LibCalLocation {
  const base = libcalBase(baseUrl);
  const page = parseSpringyPage(html);
  const lidOptions = selectOptions(html, "lid");
  const groupOptions = selectOptions(html, "gid");

  const rooms: ParsedRoom[] = [];
  const seen = new Set<number>();
  for (const literal of resourceLiterals(html)) {
    const room = parseRoom(literal, base);
    if (!room || seen.has(room.itemId)) continue;
    seen.add(room.itemId);
    rooms.push(room);
    if (rooms.length >= MAX_ROOMS) break;
  }

  const selected = lidOptions.find((option) => option.selected && option.value > 0);
  const lid = page.locationId ?? selected?.value ?? rooms[0]?.lid ?? requestedLid;
  if (lid === undefined) throw new Error("LibCal page names no location.");

  const groups: LibCalGroup[] = [];
  for (const option of groupOptions) {
    if (option.value > 0 && !groups.some((group) => group.gid === option.value)) groups.push({ gid: option.value, name: option.label });
    if (groups.length >= MAX_GROUPS) break;
  }
  // Fall back to the groups the rooms name when the page has no category menu.
  for (const room of rooms) {
    if (!groups.some((group) => group.gid === room.gid)) groups.push({ gid: room.gid, name: room.group ?? `Group ${room.gid}` });
  }

  const name = lidOptions.find((option) => option.value === lid)?.label;
  const otherLocations = lidOptions
    .filter((option) => option.value > 0 && option.value !== lid)
    .map((option) => ({ lid: option.value, name: option.label }))
    .filter((option, index, all) => all.findIndex((other) => other.lid === option.lid) === index)
    .slice(0, MAX_LOCATIONS);

  const gid = page.groupId && page.groupId > 0 ? page.groupId : rooms[0]?.gid;
  const seatBooking = page.isSeatBooking ?? (rooms.length ? rooms.every((room) => room.kind === "seat") : undefined);
  return {
    lid,
    ...(name ? { name } : {}),
    ...(gid !== undefined ? { gid } : {}),
    ...(seatBooking !== undefined && gid !== undefined ? { seatBooking } : {}),
    groups,
    rooms: rooms.map(({ lid: _lid, ...room }) => room),
    otherLocations,
  };
}

/** Parse one grid response. Drops checksums. Throws LibCalUnavailableError on an unexpected shape. */
export function parseLibCalGrid(json: unknown): { slots: LibCalSlot[]; windowEnd: boolean } {
  const root = asObject(json);
  if (!root || !Array.isArray(root.slots)) throw new LibCalUnavailableError("LibCal availability returned an unexpected response.");
  const slots: LibCalSlot[] = [];
  for (const raw of root.slots) {
    const slot = asObject(raw);
    const itemId = integer(slot?.itemId);
    const start = typeof slot?.start === "string" ? slot.start.trim() : "";
    const end = typeof slot?.end === "string" ? slot.end.trim() : "";
    if (itemId === undefined || !DATE_TIME.test(start) || !DATE_TIME.test(end) || end <= start) continue;
    const className = typeof slot?.className === "string" ? slot.className.trim() : "";
    slots.push(className ? { itemId, start, end, available: false, status: className.slice(0, 64) } : { itemId, start, end, available: true });
    if (slots.length >= MAX_SLOTS) break;
  }
  return { slots, windowEnd: root.windowEnd === true };
}

/** The location's groups and the rooms of one group (default: its first). One GET. */
export async function libcalLocations(options: LibCalLocationsOptions): Promise<LibCalLocation> {
  const url = libcalSpacesUrl(options.baseUrl, options.lid, options.gid);
  const html = await request(options, url, { method: "GET", headers: { Accept: "text/html" } }, "html");
  if (!/resources\.push\(|<select[^>]*\bid=["']lid["']|springyPage/.test(html)) {
    throw new LibCalUnavailableError("LibCal spaces page did not look like a LibCal spaces page (a bot check may have answered).");
  }
  return parseLibCalSpacesPage(html, options.baseUrl, options.lid);
}

/** Raw availability slots for one group over 1-3 days. One POST per grid page. */
export async function libcalAvailability(options: LibCalAvailabilityOptions): Promise<LibCalAvailability> {
  const base = libcalBase(options.baseUrl);
  const lid = positiveId(options.lid, "lid");
  const gid = positiveId(options.gid, "gid");
  const start = validDate(options.date);
  const days = options.days ?? 1;
  if (!Number.isInteger(days) || days < 1 || days > LIBCAL_MAX_DAYS) throw new RangeError(`days must be 1-${LIBCAL_MAX_DAYS}.`);
  const end = addDays(start, days);
  const groupRooms = options.rooms?.filter((room) => room.gid === gid) ?? [];
  const seat = options.seat ?? (groupRooms.length > 0 && groupRooms.every((room) => room.kind === "seat"));
  const maxPages = clampInt(options.maxPages ?? LIBCAL_DEFAULT_MAX_PAGES, 1, LIBCAL_MAX_PAGES);
  const expected = new Set(groupRooms.map((room) => room.itemId));

  const url = `${base}${LIBCAL_GRID_PATH}`;
  const referer = `${base}${LIBCAL_SPACES_PATH}?lid=${lid}`;
  const seenItems = new Set<number>();
  const slots: LibCalSlot[] = [];
  const seenSlots = new Set<string>();
  let windowEnd = false;
  let pages = 0;
  let complete = false;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const body = await request(options, url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Referer: referer,
      },
      body: libcalGridBody({ lid, gid, seat, start, end, pageIndex }),
    }, "json");
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new LibCalUnavailableError("LibCal availability did not return JSON (a bot check may have answered).");
    }
    const parsed = parseLibCalGrid(json);
    pages += 1;
    windowEnd ||= parsed.windowEnd;
    const pageItems = new Set(parsed.slots.map((slot) => slot.itemId));
    let newItems = 0;
    for (const item of pageItems) if (!seenItems.has(item)) { seenItems.add(item); newItems += 1; }
    for (const slot of parsed.slots) {
      const key = `${slot.itemId}|${slot.start}`;
      if (seenSlots.has(key)) continue;
      seenSlots.add(key);
      slots.push(slot);
    }
    const allExpectedSeen = expected.size > 0 && [...expected].every((item) => seenItems.has(item));
    // Done when every known room is in, the page added nothing, or it was short of a full page.
    if (allExpectedSeen || newItems === 0 || pageItems.size < LIBCAL_PAGE_SIZE) {
      complete = true;
      break;
    }
  }

  return { lid, gid, start, end, seat, slots, windowEnd, pages, complete };
}

/**
 * Merge free slots into contiguous blocks per room and day. Only whole slots are
 * used: with `from`/`to`, a slot counts if it starts at or after `from` and ends
 * at or before `to`. Slots for items not in `rooms` are ignored. Sorted by date,
 * start, then room name; rooms with no free time are omitted.
 */
export function freeBlocks(slots: LibCalSlot[], rooms: LibCalRoom[], filter: FreeBlockFilter = {}): LibCalFreeBlock[] {
  const from = filter.from !== undefined ? clockMinutes(filter.from, "from") : 0;
  const to = filter.to !== undefined ? clockMinutes(filter.to, "to") : 24 * 60;
  const minCapacity = filter.minCapacity ?? 0;
  const minMinutes = filter.minMinutes ?? 0;
  const byItem = new Map<number, LibCalRoom>();
  for (const room of rooms) {
    if ((room.capacity ?? 1) >= minCapacity) byItem.set(room.itemId, room);
  }

  // itemId|date -> [startMinute, endMinute] free intervals
  const intervals = new Map<string, Array<[number, number]>>();
  for (const slot of slots) {
    if (!slot.available || !byItem.has(slot.itemId)) continue;
    const date = slot.start.slice(0, 10);
    const startMin = minutesOfDay(slot.start);
    const endMin = slot.end.slice(0, 10) === date ? minutesOfDay(slot.end) : slot.end.slice(0, 10) === addDays(date, 1) && minutesOfDay(slot.end) === 0 ? 24 * 60 : undefined;
    if (endMin === undefined || endMin <= startMin) continue;
    if (startMin < from || endMin > to) continue;
    const key = `${slot.itemId}|${date}`;
    const list = intervals.get(key) ?? [];
    list.push([startMin, endMin]);
    intervals.set(key, list);
  }

  const blocks: LibCalFreeBlock[] = [];
  for (const [key, list] of intervals) {
    const [itemText, date = ""] = key.split("|");
    const room = byItem.get(Number(itemText));
    if (!room) continue;
    list.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [start, end] of list) {
      const last = merged[merged.length - 1];
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    for (const [start, end] of merged) {
      const minutes = end - start;
      if (minutes < minMinutes) continue;
      blocks.push({
        room: room.name,
        itemId: room.itemId,
        eid: room.eid,
        kind: room.kind,
        ...(room.capacity !== undefined ? { capacity: room.capacity } : {}),
        gid: room.gid,
        date,
        start: clock(start),
        end: clock(end),
        minutes,
        bookUrl: room.url,
      });
    }
  }
  return blocks.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.room.localeCompare(b.room) || a.itemId - b.itemId);
}

async function request(options: BaseOptions, url: string, init: RequestInit, expect: "html" | "json"): Promise<string> {
  assertReadOnlyPath(url, options.baseUrl);
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike | undefined);
  if (!fetchImpl) throw new Error("No fetch implementation is available.");
  const signal = options.signal ?? (typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(DEFAULT_TIMEOUT_MS) : undefined);
  const headers = { ...(init.headers as Record<string, string>), "User-Agent": options.userAgent ?? LIBCAL_DEFAULT_USER_AGENT };
  const response = await fetchImpl(url, { ...init, headers, redirect: "manual", ...(signal ? { signal } : {}) });
  const what = expect === "json" ? "LibCal availability" : "LibCal spaces page";
  if (response.status >= 300 && response.status < 400) {
    throw new LibCalUnavailableError(`${what} redirected (HTTP ${response.status}) instead of answering.`, response.status);
  }
  if (!response.ok) {
    const hint = response.status === 403 || response.status === 429 ? " LibCal refused or rate-limited the request; try again later." : "";
    throw new LibCalUnavailableError(`${what} returned HTTP ${response.status}.${hint}`, response.status);
  }
  const length = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_RESPONSE_CHARS) throw new LibCalUnavailableError(`${what} response is too large.`);
  const body = await response.text();
  if (body.length > MAX_RESPONSE_CHARS) throw new LibCalUnavailableError(`${what} response is too large.`);
  if (expect === "json") {
    const type = response.headers.get("content-type") ?? "";
    if (/text\/html/i.test(type) || /^\s*</.test(body)) {
      throw new LibCalUnavailableError(`${what} returned HTML instead of JSON (a bot check may have answered).`, response.status);
    }
  }
  return body;
}

/** Every request must stay on the configured host and on one of the two read-only paths. */
function assertReadOnlyPath(url: string, baseUrl: string): void {
  const base = new URL(libcalBase(baseUrl));
  const target = new URL(url);
  const prefix = base.pathname.replace(/\/+$/, "");
  const path = target.pathname.startsWith(prefix) ? target.pathname.slice(prefix.length) : "";
  if (target.origin !== base.origin || !ALLOWED_PATHS.has(path)) throw new Error("LibCal client refused a request outside its read-only paths.");
}

interface SpringyPage {
  locationId?: number;
  groupId?: number;
  isSeatBooking?: boolean;
}

function parseSpringyPage(html: string): SpringyPage {
  const index = html.indexOf("var springyPage");
  if (index < 0) return {};
  const window = html.slice(index, index + 20_000);
  const locationId = integer(window.match(/\blocationId\s*:\s*(\d+)/)?.[1]);
  const groupId = integer(window.match(/\bgroupId\s*:\s*(\d+)/)?.[1]);
  const seatText = window.match(/\bisSeatBooking\s*:\s*(true|false|1|0)\b/)?.[1];
  return {
    ...(locationId !== undefined ? { locationId } : {}),
    ...(groupId !== undefined ? { groupId } : {}),
    ...(seatText !== undefined ? { isSeatBooking: seatText === "true" || seatText === "1" } : {}),
  };
}

function selectOptions(html: string, id: string): Array<{ value: number; label: string; selected: boolean }> {
  const select = html.match(new RegExp(`<select\\b[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)</select>`, "i"));
  if (!select?.[1]) return [];
  const options: Array<{ value: number; label: string; selected: boolean }> = [];
  for (const match of select[1].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
    const attributes = match[1] ?? "";
    const value = integer(attributes.match(/\bvalue\s*=\s*["']?(\d+)/i)?.[1]);
    const label = cleanText(match[2] ?? "", MAX_NAME_CHARS);
    if (value === undefined || !label) continue;
    options.push({ value, label, selected: /\bselected\b/i.test(attributes) });
  }
  return options;
}

/** The body of every `resources.push({ ... });` object literal. */
function resourceLiterals(html: string): string[] {
  return [...html.matchAll(/resources\.push\(\s*\{([\s\S]*?)\}\s*\)\s*;/g)].map((match) => match[1] ?? "");
}

type LiteralValue = string | number | boolean;

/** Flat `key: value` pairs from a JS object literal: quoted strings (JS escapes), numbers, booleans. */
function literalFields(literal: string): Map<string, LiteralValue> {
  const fields = new Map<string, LiteralValue>();
  const pattern = /([A-Za-z_$][\w$]*)\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|(-?\d+(?:\.\d+)?)|(true|false))/g;
  for (const match of literal.matchAll(pattern)) {
    const key = match[1];
    if (!key || fields.has(key)) continue;
    if (match[2] !== undefined) fields.set(key, unescapeJs(match[2]));
    else if (match[3] !== undefined) fields.set(key, unescapeJs(match[3]));
    else if (match[4] !== undefined) fields.set(key, Number(match[4]));
    else if (match[5] !== undefined) fields.set(key, match[5] === "true");
  }
  return fields;
}

interface ParsedRoom extends LibCalRoom {
  lid?: number;
}

function parseRoom(literal: string, base: string): ParsedRoom | undefined {
  const fields = literalFields(literal);
  const eid = integer(fields.get("eid"));
  const seatId = integer(fields.get("seatId"));
  const gid = integer(fields.get("gid"));
  const idText = fields.get("id");
  const idNumber = typeof idText === "string" ? integer(idText.match(/^eid_(\d+)$/)?.[1]) : undefined;
  const itemId = idNumber ?? seatId ?? eid;
  const rawTitle = fields.get("title");
  const name = typeof rawTitle === "string" ? cleanText(rawTitle, MAX_NAME_CHARS) : "";
  if (eid === undefined || itemId === undefined || gid === undefined || !name) return undefined;

  const kind: LibCalRoom["kind"] = seatId !== undefined ? "seat" : "space";
  const declared = integer(fields.get("capacity"));
  const fromTitle = integer(name.match(/\(\s*capacity\s*(\d+)\s*\)/i)?.[1]);
  const capacity = declared && declared > 0 ? declared : fromTitle && fromTitle > 0 ? fromTitle : undefined;
  const grouping = fields.get("grouping");
  const group = typeof grouping === "string" ? cleanText(grouping, MAX_NAME_CHARS) : "";
  const lid = integer(fields.get("lid"));

  return {
    itemId,
    eid,
    ...(seatId !== undefined ? { seatId } : {}),
    kind,
    name,
    ...(capacity !== undefined ? { capacity } : {}),
    gid,
    ...(group ? { group } : {}),
    url: itemUrl(fields.get("url"), base, kind, kind === "seat" ? (seatId ?? itemId) : eid),
    ...(lid !== undefined ? { lid } : {}),
  };
}

/** Only LibCal's own /space/<n> or /seat/<n> pages are passed through; anything else is rebuilt. */
function itemUrl(raw: LiteralValue | undefined, base: string, kind: LibCalRoom["kind"], id: number): string {
  if (typeof raw === "string" && /^\/(space|seat)\/\d+$/.test(raw.trim())) return `${base}${raw.trim()}`;
  return `${base}/${kind}/${id}`;
}

function unescapeJs(value: string): string {
  return value.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_all, body: string) => {
    if (body[0] === "u" && body.length > 1) {
      const hex = body[1] === "{" ? body.slice(2, -1) : body.slice(1);
      const code = Number.parseInt(hex, 16);
      return Number.isInteger(code) && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    if (body[0] === "x" && body.length === 3) return String.fromCharCode(Number.parseInt(body.slice(1), 16));
    return ({ n: " ", r: " ", t: " ", b: "", f: "", v: "", "0": "" } as Record<string, string>)[body] ?? body;
  });
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/;

function validDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError("date must be YYYY-MM-DD.");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.toISOString().slice(0, 10) !== value) throw new RangeError("date is not a real calendar date.");
  return value;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function minutesOfDay(dateTime: string): number {
  return Number(dateTime.slice(11, 13)) * 60 + Number(dateTime.slice(14, 16));
}

function clockMinutes(value: string, name: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  const minutes = match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
  if (!match || Number(match[2]) > 59 || minutes > 24 * 60) throw new RangeError(`${name} must be HH:MM.`);
  return minutes;
}

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function positiveId(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer.`);
  return value;
}

function nonNegativeId(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer.`);
  return value;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function integer(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d{1,15}$/.test(value)) return Number(value);
  return undefined;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
