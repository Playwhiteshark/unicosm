import assert from "node:assert/strict";
import { test } from "node:test";

import type { DeviceToolCall, DeviceToolResult } from "../relay-worker/src/device-session.js";
import { COMPUTER_FIRST_DEADLINE_MS, computerUnavailable, mergeSearches, route, type Sides } from "../relay-worker/src/routing.js";

const call = (tool: string, args: Record<string, unknown> = {}, deadlineMs = 90_000): DeviceToolCall =>
  ({ type: "tool_call", requestId: "r1", tool, arguments: args, deadlineMs }) as DeviceToolCall;
const ok = (content: unknown): DeviceToolResult => ({ type: "tool_result", requestId: "r1", ok: true, content: typeof content === "string" ? content : JSON.stringify(content) });
const fail = (error: string): DeviceToolResult => ({ type: "tool_result", requestId: "r1", ok: false, error });

/** Fake sides that record what each was asked. */
function sides(options: { online: boolean; computer?: DeviceToolResult; worker?: DeviceToolResult | null }) {
  const log: string[] = [];
  const deadlines: number[] = [];
  const s: Sides = {
    computerOnline: async () => options.online,
    computer: async (c) => {
      log.push(`computer:${c.tool}`);
      deadlines.push(c.deadlineMs);
      return options.computer ?? fail("Paired device is offline or has an invalid session count.");
    },
    worker: async (c) => {
      log.push(`worker:${c.tool}`);
      return options.worker === undefined ? null : options.worker;
    },
  };
  return { s, log, deadlines };
}

test("with the computer offline the Worker answers, and the helper is asked only when the Worker has nothing", async () => {
  const a = sides({ online: false, worker: ok("from worker") });
  assert.deepEqual(await route(call("moodle_courses"), a.s), ok("from worker"));
  assert.deepEqual(a.log, ["worker:moodle_courses"]);

  const b = sides({ online: false, worker: null });
  const result = await route(call("moodle_courses"), b.s);
  assert.equal(result.ok, false);
  assert.deepEqual(b.log, ["worker:moodle_courses", "computer:moodle_courses"], "the offline error comes from the helper side");
});

test("with the computer connected it answers first, within a shorter deadline, and the Worker is not asked", async () => {
  const a = sides({ online: true, computer: ok("from computer"), worker: ok("from worker") });
  assert.deepEqual(await route(call("moodle_quiz_results", { courseId: 1 }), a.s), ok("from computer"));
  assert.deepEqual(a.log, ["computer:moodle_quiz_results"]);
  assert.deepEqual(a.deadlines, [COMPUTER_FIRST_DEADLINE_MS]);

  const short = sides({ online: true, computer: ok("x") });
  await route(call("moodle_courses", {}, 10_000), short.s);
  assert.deepEqual(short.deadlines, [10_000], "a shorter deadline the call already has is kept");
});

test("the computer's real answers stand, errors included; only 'can't answer now' falls back", async () => {
  const notFound = sides({ online: true, computer: fail("Course 9 is not one of your enrolled Moodle courses."), worker: ok("worker") });
  assert.equal((await route(call("moodle_course_outline"), notFound.s)).ok, false);
  assert.deepEqual(notFound.log, ["computer:moodle_course_outline"]);

  for (const error of [
    "Device response deadline exceeded.",
    "Paired device disconnected before returning a result.",
    "Paired device connection failed.",
    "Moodle rejected the connector's Moodle app token (expired or reset). Run `unicosm signin moodle` to sign in again.",
    "Students' Union browser session is no longer authenticated. Run `unicosm signin union` locally and sign in again.",
    "Tool study_spaces is not approved for this helper.",
  ]) {
    const lapsed = sides({ online: true, computer: fail(error), worker: ok("from worker") });
    assert.deepEqual(await route(call("moodle_courses"), lapsed.s), ok("from worker"), error);
    assert.deepEqual(lapsed.log, ["computer:moodle_courses", "worker:moodle_courses"]);
  }
});

test("when neither side can answer, the student sees both reasons", async () => {
  const both = sides({ online: true, computer: fail("Device response deadline exceeded."), worker: fail("Moodle isn't signed in. Open this private link...") });
  const result = await route(call("moodle_courses"), both.s);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /^Device response deadline exceeded\. The Worker couldn't answer instead: Moodle isn't signed in/);

  const nothing = sides({ online: true, computer: fail("Device response deadline exceeded."), worker: null });
  assert.deepEqual(await route(call("library_search"), nothing.s), fail("Device response deadline exceeded."));
});

test("connector_status and document_cache_status show both sides", async () => {
  const a = sides({ online: true, computer: ok({ runtime: "computer", version: "0.4.0" }), worker: ok({ runtime: "cloudflare-worker", version: "0.4.0" }) });
  const result = await route(call("connector_status"), a.s);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(result.ok ? result.content : ""), { computer: { runtime: "computer", version: "0.4.0" }, worker: { runtime: "cloudflare-worker", version: "0.4.0" } });
  assert.deepEqual(a.log.sort(), ["computer:connector_status", "worker:connector_status"]);

  const down = sides({ online: true, computer: fail("Device response deadline exceeded."), worker: ok("plain text") });
  const both = await route(call("document_cache_status"), down.s);
  assert.deepEqual(JSON.parse(both.ok ? both.content : ""), { computer: { error: "Device response deadline exceeded." }, worker: { text: "plain text" } });

  const noWorker = sides({ online: true, computer: ok({ runtime: "computer" }), worker: null });
  assert.deepEqual(await route(call("connector_status"), noWorker.s), ok({ runtime: "computer" }), "no built-in runtime: the computer's answer as it is");
});

test("document_search merges both caches best first, once per file, within the limit", async () => {
  const computer = { query: "fourier", cachedDocuments: 3, matches: [
    { score: 9, sourceKey: "moodle:a", title: "A" },
    { score: 2, sourceKey: "moodle:b", title: "B (computer)" },
    { score: 1, title: "no key" },
  ] };
  const worker = { query: "fourier", cachedDocuments: 2, matches: [
    { score: 5, sourceKey: "moodle:b", title: "B (worker)" },
    { score: 4, sourceKey: "moodle:c", title: "C" },
  ] };
  const a = sides({ online: true, computer: ok(computer), worker: ok(worker) });
  const result = await route(call("document_search", { query: "fourier", limit: 3 }), a.s);
  const merged = JSON.parse(result.ok ? result.content : "");
  assert.equal(merged.query, "fourier");
  assert.equal(merged.cachedDocuments, 5);
  assert.deepEqual(merged.matches.map((m: { title: string; cache: string }) => `${m.title}@${m.cache}`), ["A@computer", "B (worker)@worker", "C@worker"]);
  assert.equal("errors" in merged, false);

  const withError = mergeSearches({ error: "Device response deadline exceeded." }, worker, 8);
  assert.deepEqual(withError.errors, { computer: "Device response deadline exceeded." });
  assert.equal(withError.matches.length, 2);
  assert.equal(mergeSearches(null, { matches: "nope" }, 8).matches.length, 0);
  assert.equal(mergeSearches({ matches: [{ title: "x" }, { title: "y" }] }, {}, 8).matches.length, 2, "matches without a key are all kept");
});

test("only 'can't answer now' errors count as the computer being unavailable", () => {
  assert.equal(computerUnavailable("Paired device is offline or has an invalid session count."), true);
  assert.equal(computerUnavailable("No reading list was found for COMP0001."), false);
  assert.equal(computerUnavailable("Invalid citation style \"x\"."), false);
});
