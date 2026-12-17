import assert from "node:assert/strict";
import { test } from "node:test";

import type { DeviceToolCall, DeviceToolResult } from "../relay-worker/src/device-session.js";
import { COMPUTER_FIRST_DEADLINE_MS, computerUnavailable, mergeSearches, route, type Sides } from "../relay-worker/src/routing.js";
import { toolNotSwitchedOnMessage } from "../src/chatgpt/device-companion.js";

const call = (tool: string, args: Record<string, unknown> = {}, deadlineMs = 90_000): DeviceToolCall =>
  ({ type: "tool_call", requestId: "r1", tool, arguments: args, deadlineMs }) as DeviceToolCall;
const ok = (content: unknown): DeviceToolResult => ({ type: "tool_result", requestId: "r1", ok: true, content: typeof content === "string" ? content : JSON.stringify(content) });
const fail = (error: string): DeviceToolResult => ({ type: "tool_result", requestId: "r1", ok: false, error });
const body = (result: DeviceToolResult) => JSON.parse(result.ok ? result.content : "null");

type Answer = DeviceToolResult | null | Error;

/** Fake sides that record what each was asked. */
function sides(options: { online: boolean | Error; ready?: boolean; computer?: Answer; worker?: Answer }) {
  const log: string[] = [];
  const deadlines: number[] = [];
  const args: Array<Record<string, unknown>> = [];
  const give = <T>(answer: Answer | undefined, otherwise: T): T | DeviceToolResult | null => {
    if (answer instanceof Error) throw answer;
    return answer === undefined ? otherwise : answer;
  };
  const s: Sides = {
    computerOnline: async () => {
      if (options.online instanceof Error) throw options.online;
      return options.online;
    },
    computer: async (c) => {
      log.push(`computer:${c.tool}`);
      deadlines.push(c.deadlineMs);
      args.push(c.arguments);
      return give(options.computer, fail("Paired device is offline or has an invalid session count.")) as DeviceToolResult;
    },
    workerReady: async () => options.ready ?? true,
    worker: async (c) => {
      log.push(`worker:${c.tool}`);
      args.push(c.arguments);
      return give(options.worker, null);
    },
  };
  return { s, log, deadlines, args };
}

// The real texts each side produces when it can't answer now.
const UNAVAILABLE = [
  "Paired device is offline or has an invalid session count.", // relay-worker/src/device-session.ts
  "Paired device disconnected before returning a result.",
  "Paired device connection failed.",
  "Device response deadline exceeded.",
  "Device response deadline exceeded while the call was waiting its turn.", // src/chatgpt/production-mcp-session.ts
  "Failed to send request to paired device.",
  "Duplicate request is already pending.",
  "Tool is not approved for assistant transport: study_spaces", // src/chatgpt/production-tool-policy.ts
  toolNotSwitchedOnMessage("study_spaces"), // the helper's module gate
  "Moodle courses provider failed: Moodle rejected the connector's Moodle app token (expired or reset). Run `unicosm signin moodle` to sign in again.",
  "Run `unicosm signin moodle` and sign in to Moodle as you normally would (this gets a Moodle app token), then restart/retry the connector.",
  "Lecture recordings (Panopto) need the Moodle browser sign-in: run `unicosm signin recordings`, complete normal SSO, then retry.",
  "Union provider failed: Students' Union browser session is no longer authenticated. Run `unicosm signin union` locally and sign in again.",
  "Panopto did not accept the connector's session, so this recording's captions could not be read.",
  "Moodle read resource provider failed: Unknown or expired fileId. Call moodle_resources again to obtain a fresh fileId.",
  "Production MCP session is not connected.",
];
// Real answers that stand, even though they are errors.
const ANSWERS = [
  "Not enrolled Moodle courses: 9. Call moodle_courses for valid course IDs, or omit courseIds to search all of them.",
  "UCL Moodle is still showing its Cloudflare browser check after many quick requests. Wait a minute and retry; you do not need to sign in again.",
  'Unknown study-space location "offline". Use one of: Student Centre, Main Library',
  "Invalid citation style \"x\".",
  "No reading list was found for COMP0001.",
];

test("only 'can't answer now' errors, in their real words, count as the computer being unavailable", () => {
  for (const error of UNAVAILABLE) assert.equal(computerUnavailable(error), true, error);
  for (const error of ANSWERS) assert.equal(computerUnavailable(error), false, error);
});

test("with the computer offline the Worker answers; the helper's offline error only when the Worker has nothing", async () => {
  const a = sides({ online: false, worker: ok("from worker") });
  assert.deepEqual(await route(call("moodle_courses"), a.s), ok("from worker"));
  assert.deepEqual(a.log, ["worker:moodle_courses"]);

  const b = sides({ online: false, worker: null });
  assert.equal((await route(call("moodle_courses"), b.s)).ok, false);
  assert.deepEqual(b.log, ["worker:moodle_courses", "computer:moodle_courses"]);

  const broken = sides({ online: new Error("Durable Object reset"), worker: ok("from worker") });
  assert.deepEqual(await route(call("moodle_courses"), broken.s), ok("from worker"), "a failed online check counts as offline");
});

test("with the computer connected it answers first; the Worker isn't asked", async () => {
  const a = sides({ online: true, computer: ok("from computer"), worker: ok("from worker") });
  assert.deepEqual(await route(call("moodle_quiz_results", { courseId: 1 }), a.s), ok("from computer"));
  assert.deepEqual(a.log, ["computer:moodle_quiz_results"]);
  assert.deepEqual(a.deadlines, [COMPUTER_FIRST_DEADLINE_MS], "a shorter deadline, since the Worker could take over");

  const short = sides({ online: true, computer: ok("x") });
  await route(call("moodle_courses", {}, 10_000), short.s);
  assert.deepEqual(short.deadlines, [10_000], "a shorter deadline the call already has is kept");

  const alone = sides({ online: true, ready: false, computer: fail("Device response deadline exceeded."), worker: ok("never") });
  assert.deepEqual(await route(call("moodle_find_activity"), alone.s), fail("Device response deadline exceeded."));
  assert.deepEqual(alone.deadlines, [90_000], "no university in the Worker: the computer keeps the whole deadline");
  assert.deepEqual(alone.log, ["computer:moodle_find_activity"], "and nothing falls back");
});

test("the computer's real answers stand, errors included; 'can't answer now' falls back to the Worker", async () => {
  for (const error of ANSWERS) {
    const a = sides({ online: true, computer: fail(error), worker: ok("worker") });
    assert.deepEqual(await route(call("moodle_course_outline"), a.s), fail(error), error);
    assert.deepEqual(a.log, ["computer:moodle_course_outline"]);
  }
  for (const error of UNAVAILABLE) {
    const a = sides({ online: true, computer: fail(error), worker: ok("from worker") });
    assert.deepEqual(await route(call("moodle_read_resource", { fileId: "f" }), a.s), ok("from worker"), error);
    assert.deepEqual(a.log, ["computer:moodle_read_resource", "worker:moodle_read_resource"]);
  }
  const threw = sides({ online: true, computer: new Error("socket closed"), worker: ok("from worker") });
  assert.deepEqual(await route(call("moodle_courses"), threw.s), fail("socket closed"), "a thrown error is an answer like any other, with its message");
});

test("when neither side can answer, the student sees both reasons, and a crashing Worker doesn't hide the computer's", async () => {
  const both = sides({ online: true, computer: fail("Device response deadline exceeded."), worker: fail("Moodle isn't signed in. Open this private link...") });
  const result = await route(call("moodle_courses"), both.s);
  assert.match(result.ok ? "" : result.error, /^Device response deadline exceeded\. The Worker couldn't answer instead: Moodle isn't signed in/);

  const nothing = sides({ online: true, computer: fail("Device response deadline exceeded."), worker: null });
  assert.deepEqual(await route(call("library_search"), nothing.s), fail("Device response deadline exceeded."));

  const crash = sides({ online: true, computer: fail("Device response deadline exceeded."), worker: new Error("fetch https://moodle.example.edu/webservice/rest/server.php?wstoken=SECRET failed") });
  const crashed = await route(call("moodle_courses"), crash.s);
  assert.equal(crashed.ok, false);
  assert.match(crashed.ok ? "" : crashed.error, /The Worker couldn't answer instead: The Worker hit an error: fetch https:\/\/moodle\.example\.edu\/webservice\/rest\/server\.php failed$/);
  assert.doesNotMatch(crashed.ok ? "" : crashed.error, /SECRET/, "query strings, where tokens live, are dropped");
});

test("a computer without a calendar link defers to the Worker's timetable", async () => {
  const empty = { calendarLinks: 0, next: null, notes: ["No timetable calendar link is set up yet"] };
  const full = { calendarLinks: 1, next: { title: "Lecture" } };
  const a = sides({ online: true, computer: ok(empty), worker: ok(full) });
  assert.deepEqual(body(await route(call("timetable_next"), a.s)), full);
  assert.deepEqual(a.log, ["computer:timetable_next", "worker:timetable_next"]);

  const neither = sides({ online: true, computer: ok(empty), worker: ok({ ...empty }) });
  assert.deepEqual(body(await route(call("timetable_events"), neither.s)), empty, "no calendar anywhere: the computer's answer");

  const own = sides({ online: true, computer: ok({ calendarLinks: 2, next: null }), worker: ok(full) });
  assert.deepEqual(body(await route(call("timetable_next"), own.s)), { calendarLinks: 2, next: null }, "a computer with its own calendar answers, even with nothing coming up");
  assert.deepEqual(own.log, ["computer:timetable_next"]);
});

test("connector_status and document_cache_status show both sides; a failing side doesn't hide the other", async () => {
  const a = sides({ online: true, computer: ok({ runtime: "computer", version: "0.4.0" }), worker: ok({ runtime: "cloudflare-worker", version: "0.4.0" }) });
  assert.deepEqual(body(await route(call("connector_status"), a.s)), { computer: { runtime: "computer", version: "0.4.0" }, worker: { runtime: "cloudflare-worker", version: "0.4.0" } });
  assert.deepEqual([...a.log].sort(), ["computer:connector_status", "worker:connector_status"]);

  const down = sides({ online: true, computer: fail("Device response deadline exceeded."), worker: ok("plain text") });
  assert.deepEqual(body(await route(call("document_cache_status"), down.s)), { computer: { error: "Device response deadline exceeded." }, worker: { text: "plain text" } });

  const crash = sides({ online: true, computer: ok({ runtime: "computer" }), worker: new Error("vault unavailable") });
  assert.deepEqual(body(await route(call("connector_status"), crash.s)), { computer: { runtime: "computer" }, worker: { error: "The Worker hit an error: vault unavailable" } });

  const noWorker = sides({ online: true, computer: ok({ runtime: "computer" }), worker: null });
  assert.deepEqual(await route(call("connector_status"), noWorker.s), ok({ runtime: "computer" }), "no built-in runtime: the computer's answer as it is");

  const neither = sides({ online: true, computer: fail("Give a search query."), worker: fail("Give a search query.") });
  assert.deepEqual(await route(call("document_search", { query: " " }), neither.s), fail("The computer: Give a search query. The Worker: Give a search query."));
});

test("document_search asks each cache for more than the limit, then merges by rank, once per file", async () => {
  const computer = { query: "fourier", cachedDocuments: 3, matches: [
    { score: 9, sourceKey: "moodle:course:7:module:701", title: "L1.pdf" },
    { score: 8, sourceKey: "moodle:course:7:module:701", title: "L1.pdf (another passage)" },
    { score: 2.9, sourceKey: "moodle:course:7:module:702", title: "L2.pdf" },
  ] };
  const worker = { query: "fourier", cachedDocuments: 3, matches: [
    { score: 0, sourceKey: "moodle:course:7:module:701:file:L1.pdf", title: "L1.pdf" },
    { score: 0, sourceKey: "moodle:course:7:module:800:file:week1/a.pdf", title: "a.pdf" },
    { score: 0, sourceKey: "moodle:course:7:module:800:file:week2/a.pdf", title: "a.pdf" },
  ] };
  const a = sides({ online: true, computer: ok(computer), worker: ok(worker) });
  const merged = body(await route(call("document_search", { query: "fourier", limit: 4 }), a.s));
  assert.deepEqual(a.args.map((x) => x.limit), [12, 12], "each cache is searched three times as deep (at most 20)");
  assert.equal(merged.query, "fourier");
  assert.equal(merged.cachedDocuments, 6);
  assert.deepEqual(
    merged.matches.map((m: { sourceKey: string; cache: string }) => `${m.sourceKey}@${m.cache}`),
    [
      "moodle:course:7:module:701@computer", // the same file on both sides: once, at the better rank
      "moodle:course:7:module:702@computer",
      "moodle:course:7:module:800:file:week1/a.pdf@worker", // two files of one folder stay apart
      "moodle:course:7:module:800:file:week2/a.pdf@worker",
    ],
  );
  assert.equal(merged.matches.some((m: { fused?: number }) => "fused" in m), false);

  const deep = sides({ online: true, computer: ok({ matches: [] }), worker: ok({ matches: [] }) });
  await route(call("document_search", { query: "x", limit: 10 }), deep.s);
  assert.deepEqual(deep.args.map((x) => x.limit), [20, 20]);
});

test("mergeSearches keeps one side's errors and tolerates odd shapes", () => {
  const withError = mergeSearches({ error: "Device response deadline exceeded." }, { matches: [{ score: 1, sourceKey: "k" }] }, 8);
  assert.deepEqual(withError.errors, { computer: "Device response deadline exceeded." });
  assert.equal(withError.matches.length, 1);
  assert.equal(mergeSearches(null, { matches: "nope" }, 8).matches.length, 0);
  assert.equal(mergeSearches({ matches: [{ title: "x" }, { title: "y" }] }, {}, 8).matches.length, 2, "matches without a key are all kept");
});

test("timetable deferral: both timetable tools, only to a Worker that has a calendar, never when the Worker isn't set up", async () => {
  const empty = { calendarLinks: 0, events: [] };
  const full = { calendarLinks: 2, events: [{ title: "Lab" }] };
  const events = sides({ online: true, computer: ok(empty), worker: ok(full) });
  assert.deepEqual(body(await route(call("timetable_events"), events.s)), full);

  for (const worker of [ok({ events: [] }), ok({ calendarLinks: "1" }), fail("Moodle isn't signed in."), ok("not json"), null]) {
    const a = sides({ online: true, computer: ok(empty), worker });
    assert.deepEqual(body(await route(call("timetable_events"), a.s)), empty, JSON.stringify(worker));
  }
  const notReady = sides({ online: true, ready: false, computer: ok(empty), worker: ok(full) });
  assert.deepEqual(body(await route(call("timetable_next"), notReady.s)), empty);
  assert.deepEqual(notReady.log, ["computer:timetable_next"]);

  const other = sides({ online: true, computer: ok({ calendarLinks: 0 }), worker: ok(full) });
  await route(call("moodle_courses"), other.s);
  assert.deepEqual(other.log, ["computer:moodle_courses"], "only timetable tools defer");

  const odd = sides({ online: true, computer: ok("plain text"), worker: ok(full) });
  assert.deepEqual(await route(call("timetable_next"), odd.s), ok("plain text"), "a computer answer without calendarLinks stands");
});

test("odd failures: what a side throws, an online check or readiness check that fails", async () => {
  const cases: Array<[unknown, string]> = [
    ["plain string thrown", "plain string thrown"],
    [{ not: "an error" }, "Paired device connection failed."],
    [new Error(""), "Paired device connection failed."],
    [new Error("line one\n\tline two  "), "line one line two"],
    [new Error("x".repeat(600)), "x".repeat(500)],
  ];
  for (const [thrown, expected] of cases) {
    const s: Sides = {
      computerOnline: async () => true,
      workerReady: async () => false,
      computer: async () => { throw thrown; },
      worker: async () => null,
    };
    assert.deepEqual(await route(call("moodle_courses"), s), fail(expected), String(expected).slice(0, 40));
  }
  const workerThrowsOdd: Sides = {
    computerOnline: async () => false,
    workerReady: async () => true,
    computer: async () => fail("never"),
    worker: async () => { throw 42; },
  };
  assert.deepEqual(await route(call("moodle_courses"), workerThrowsOdd), fail("The Worker hit an error: unknown error"));

  const offlineCheckFails = sides({ online: new Error("stub gone"), worker: null });
  await route(call("moodle_courses"), offlineCheckFails.s);
  assert.deepEqual(offlineCheckFails.log, ["worker:moodle_courses", "computer:moodle_courses"], "a failed online check is offline: Worker first");

  const deadlines: number[] = [];
  const readinessFails: Sides = {
    computerOnline: async () => true,
    workerReady: async () => { throw new Error("vault gone"); },
    computer: async (c) => { deadlines.push(c.deadlineMs); return fail("Device response deadline exceeded."); },
    worker: async () => ok("never asked"),
  };
  assert.deepEqual(await route(call("moodle_courses"), readinessFails), fail("Device response deadline exceeded."));
  assert.deepEqual(deadlines, [90_000], "unknown readiness counts as not ready: full deadline, no fallback");
});

test("combined calls give the computer the shorter deadline, search 20 deep by default, and rank within each cache by score", async () => {
  const status = sides({ online: true, computer: ok({}), worker: ok({}) });
  await route(call("connector_status"), status.s);
  assert.deepEqual(status.deadlines, [COMPUTER_FIRST_DEADLINE_MS]);

  const unsorted = { cachedDocuments: "many", matches: [
    { score: 1, sourceKey: "low", title: "low" },
    { score: 5, sourceKey: "high", title: "high" },
    ...Array.from({ length: 10 }, (_, i) => ({ score: 0.5, sourceKey: `k${i}` })),
  ] };
  const a = sides({ online: true, computer: ok(unsorted), worker: ok({ matches: [] }) });
  const merged = body(await route(call("document_search", { query: "x" }), a.s));
  assert.deepEqual(a.args.map((x) => x.limit), [20, 20], "no limit given: 8, searched three times as deep, at most 20");
  assert.equal(merged.matches.length, 8);
  assert.deepEqual(merged.matches.slice(0, 2).map((m: { title: string }) => m.title), ["high", "low"]);
  assert.equal(merged.cachedDocuments, 0, "a count that isn't a number is ignored");

  // The same file, ranked better in the Worker: the Worker's copy is kept.
  const better = mergeSearches(
    { matches: [{ score: 9, sourceKey: "moodle:course:1:module:2" }, { score: 3, sourceKey: "moodle:course:1:module:5" }] },
    { matches: [{ score: 0, sourceKey: "moodle:course:1:module:5:file:a.pdf" }] },
    8,
  );
  assert.deepEqual(better.matches.map((m) => `${m.sourceKey}@${m.cache}`), ["moodle:course:1:module:2@computer", "moodle:course:1:module:5:file:a.pdf@worker"]);
});
