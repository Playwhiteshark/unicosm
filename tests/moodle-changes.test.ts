import assert from "node:assert/strict";
import { test } from "node:test";

import { changesSince, collectChanges, describeChanges, type ChangeModule, type ChangesDeps, type CourseInfo, type RawUpdateInstance } from "../src/moodle/changes.js";
import { TokenMoodleClient } from "../src/moodle/token-client.js";
import { MoodleWsClient, MoodleWsError } from "../src/moodle/ws-client.js";

const SINCE = 1_800_000_000; // seconds
const NOW_MS = (SINCE + 7 * 86_400) * 1000;

const modules: ChangeModule[] = [
  { id: 1, name: "Lab 7 brief", type: "assign", url: "https://m.example/mod/assign/view.php?id=1", sectionNumber: 3, sectionName: "Week 3", dates: ["Due: Friday"] },
  {
    id: 2, name: "Lecture notes", type: "resource", sectionNumber: 3, sectionName: "",
    files: [
      { name: "old.pdf", created: SINCE - 100, modified: SINCE - 50 },
      { name: "new.pdf", created: SINCE + 10 },
      { name: "edited.pdf", created: SINCE - 900, modified: SINCE + 20 },
    ],
  },
  { id: 3, name: "Announcements", type: "forum" },
  { id: 4, name: "Quiz 2", type: "quiz" },
];

const update = (id: number, ...updates: RawUpdateInstance["updates"]): RawUpdateInstance => ({ contextlevel: "module", id, updates });

test("changes are named from the outline, with the student's own activity left out", () => {
  const changes = describeChanges([
    update(1, { name: "configuration", timeupdated: SINCE + 3600 }, { name: "completion" }),
    update(2, { name: "contentfiles", itemids: [9] }),
    update(3, { name: "discussions" }),
    update(4, { name: "attempts" }, { name: "completion" }), // only the student's own: dropped
    update(99, { name: "configuration", timeupdated: SINCE + 1 }), // not visible in the outline: dropped
    { contextlevel: "course", id: 7, updates: [{ name: "configuration" }] },
  ], modules, SINCE);

  assert.deepEqual(changes.map((c) => c.moduleId), [1, 2, 3], "settings changes with a time first, then the rest");
  assert.deepEqual(changes[0], {
    moduleId: 1, name: "Lab 7 brief", type: "assign", section: "Week 3", url: "https://m.example/mod/assign/view.php?id=1",
    changed: ["added, or its settings or description changed"],
    updatedAt: new Date((SINCE + 3600) * 1000).toISOString(),
    dates: ["Due: Friday"],
  });
  assert.deepEqual(changes[1]?.files, ["new.pdf", "edited.pdf"], "only files created or changed after the date");
  assert.equal(changes[1]?.section, "Section 3", "an unnamed section is named by its number");
  assert.deepEqual(changes[2]?.changed, ["new or updated forum discussions"]);
});

test("unknown change kinds keep Moodle's name; other file areas count as files; a grade is labelled", () => {
  const [a, b] = describeChanges([
    update(1, { name: "gradeitems" }, { name: "grades" }, { name: "entries" }),
    update(2, { name: "introfiles" }, { name: "packagefiles" }),
  ], modules, SINCE);
  assert.deepEqual(a?.changed, ["your grade changed", "entries"]);
  assert.deepEqual(b?.changed, ["files in the description added or changed", "files added or changed"]);
  assert.deepEqual(b?.files, ["new.pdf", "edited.pdf"]);
});

type Answer = RawUpdateInstance[] | Error | ((ids: number[]) => RawUpdateInstance[]);

function deps(overrides: Partial<ChangesDeps> & { courseList?: CourseInfo[]; answers?: Record<number, Answer> } = {}) {
  const calls: string[] = [];
  const courseList = overrides.courseList ?? [
    { id: 10, shortname: "NOW", fullname: "Current", startDate: SINCE - 86_400 * 60, endDate: SINCE + 86_400 * 60 },
    { id: 11, shortname: "OLD", fullname: "Last year", startDate: SINCE - 86_400 * 400, endDate: SINCE - 86_400 * 30 },
    { id: 12, shortname: "OPEN", fullname: "No end date", endDate: 0 },
  ];
  const answers = overrides.answers ?? { 10: [update(1, { name: "configuration", timeupdated: SINCE + 5 })], 12: [update(4, { name: "completion" })] };
  const d: ChangesDeps = {
    courses: async () => courseList,
    modules: async (courseId) => { calls.push(`modules:${courseId}`); return modules; },
    checkUpdates: async (courseId, ids, since) => {
      calls.push(`check:${courseId}:${ids.join(",")}:${since}`);
      const answer = answers[courseId] ?? [];
      if (answer instanceof Error) throw answer;
      return typeof answer === "function" ? answer(ids) : answer;
    },
    isFatal: (error) => error instanceof MoodleWsError && error.code === "invalid_token",
    now: () => NOW_MS,
    ...overrides,
  };
  return { d, calls };
}

test("current courses only by default; every activity but labels is checked in one request", async () => {
  const { d, calls } = deps();
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(calls, ["modules:10", `check:10:1,2,3,4:${SINCE}`, "modules:12", `check:12:1,2,3,4:${SINCE}`], "the ended course isn't asked");
  assert.equal(result.checkedCourses, 2);
  assert.equal(result.totalCourses, 2);
  assert.equal(result.endedCoursesNotChecked, 1);
  assert.equal(result.changeCount, 1, "course 12 had only the student's own activity");
  assert.deepEqual(result.courses.map((c) => [c.courseId, c.shortname, c.changes.length]), [[10, "NOW", 1]]);
  assert.equal(result.since, new Date(SINCE * 1000).toISOString());
  assert.equal("incomplete" in result, false);
  assert.equal("truncated" in result, false);

  const labelsOnly = deps({ modules: async () => [{ id: 50, name: "Welcome", type: "label" }] });
  const quiet = await collectChanges(labelsOnly.d, { sinceMs: SINCE * 1000, courseIds: [10], limit: 60 });
  assert.equal(quiet.checkedCourses, 1);
  assert.deepEqual(labelsOnly.calls, [], "a course of labels needs no update check");
});

test("courseIds can name an ended course; an unknown course is refused with the fix", async () => {
  const { d, calls } = deps();
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, courseIds: [11], limit: 60 });
  assert.deepEqual(calls, ["modules:11", `check:11:1,2,3,4:${SINCE}`]);
  assert.equal(result.totalCourses, 1);
  assert.equal("endedCoursesNotChecked" in result, false);
  await assert.rejects(collectChanges(d, { sinceMs: SINCE * 1000, courseIds: [10, 404], limit: 60 }), /Not enrolled Moodle courses: 404\. Call moodle_courses/);
});

test("an activity type whose update check breaks Moodle is asked on its own, named, and left out for later courses", async () => {
  const forumBreaks = (ids: number[]) => {
    if (ids.includes(3)) throw new Error("array_keys(): Argument #1 ($array) must be of type array (unknown)");
    return ids.includes(1) ? [update(1, { name: "configuration", timeupdated: SINCE + 9 })] : [];
  };
  const { d, calls } = deps({ answers: { 10: forumBreaks, 12: forumBreaks } });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(calls, [
    "modules:10", `check:10:1,2,3,4:${SINCE}`,
    `check:10:1:${SINCE}`, `check:10:2:${SINCE}`, `check:10:3:${SINCE}`, `check:10:4:${SINCE}`,
    "modules:12", `check:12:1,2,4:${SINCE}`,
  ]);
  assert.equal(result.checkedCourses, 2);
  assert.deepEqual(result.courses.map((c) => [c.courseId, c.changes.map((x) => x.moduleId)]), [[10, [1]], [12, [1]]]);
  assert.deepEqual(result.incomplete?.typesNotChecked?.map(({ type, reason, courses }) => ({ type, reason, courses })), [
    { type: "forum", reason: "array_keys(): Argument #1 ($array) must be of type array (unknown)", courses: ["NOW", "OPEN"] },
  ]);
  assert.match(result.incomplete?.typesNotChecked?.[0]?.note ?? "", /Open those activities/);
  assert.equal("failed" in (result.incomplete ?? {}), false);
});

test("a course where every type fails is reported with Moodle's reason; the others still answer; a broken sign-in ends the call", async () => {
  const { d } = deps({ answers: { 10: new Error("Moodle said:\n course is being upgraded"), 12: [update(3, { name: "discussions" })] } });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(result.incomplete?.failed, [{ courseId: 10, shortname: "NOW", reason: "Moodle said: course is being upgraded" }]);
  assert.deepEqual(result.courses.map((c) => c.courseId), [12]);
  assert.equal(result.checkedCourses, 1);

  const outlineFails = deps({ modules: async () => { throw new Error("outline unavailable"); } });
  const noOutline = await collectChanges(outlineFails.d, { sinceMs: SINCE * 1000, courseIds: [10], limit: 60 });
  assert.deepEqual(noOutline.incomplete?.failed?.map((f) => f.reason), ["outline unavailable"]);

  const broken = deps({ answers: { 10: new MoodleWsError("Invalid token", "invalid_token") } });
  await assert.rejects(collectChanges(broken.d, { sinceMs: SINCE * 1000, limit: 60 }), /Invalid token/);
  let n = 0;
  const brokenMidway = deps({ answers: { 10: () => { n += 1; throw n === 1 ? new Error("type broke") : new MoodleWsError("Invalid token", "invalid_token"); } } });
  await assert.rejects(collectChanges(brokenMidway.d, { sinceMs: SINCE * 1000, limit: 60 }), /Invalid token/, "an expired sign-in while retrying by type still ends the call");
});

test("the request cap and the time budget leave courses for a later call, by name", async () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ id: 20 + i, shortname: `C${i}`, fullname: `Course ${i}` }));
  const capped = deps({ courseList: many, maxRequests: 5 });
  const result = await collectChanges(capped.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.equal(result.checkedCourses, 2, "two requests per course: 5 allows two");
  assert.deepEqual(result.incomplete?.notChecked?.map((c) => c.courseId), [22, 23, 24]);
  assert.match(result.incomplete?.reason ?? "", /pass courseIds/);

  const tight = deps({ courseList: many.slice(0, 1), maxRequests: 4, answers: { 20: (ids) => { if (ids.length > 1) throw new Error("list broke"); return []; } } });
  const noRoom = await collectChanges(tight.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(noRoom.incomplete?.failed?.map((f) => f.reason), ["list broke"], "no room to ask four types on their own: the course is reported, not half-checked");

  let clock = NOW_MS;
  const slow = deps({ courseList: many, budgetMs: 1000, now: () => clock, checkUpdates: async () => { clock += 600; return []; } });
  const timed = await collectChanges(slow.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.equal(timed.checkedCourses, 2, "the third course starts after the budget");
  assert.equal(timed.incomplete?.notChecked?.length, 3);
});

test("limit caps the changes listed and says so", async () => {
  const lots = Array.from({ length: 4 }, (_, i) => update(1 + (i % 3), { name: "configuration", timeupdated: SINCE + i }));
  const { d } = deps({ answers: { 10: lots, 12: lots } });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 4 });
  assert.equal(result.changeCount, 4);
  assert.deepEqual(result.courses.map((c) => c.changes.length), [4]);
  assert.match(result.truncated ?? "", /first 4 changes/);
  const exact = await collectChanges(deps({ answers: { 10: lots } }).d, { sinceMs: SINCE * 1000, limit: 4 });
  assert.equal("truncated" in exact, false, "exactly the limit is not cut");
});

test("since comes from an ISO date or sinceDays, and odd values are refused with the fix", () => {
  assert.equal(changesSince({ sinceDays: 3 }, NOW_MS), NOW_MS - 3 * 86_400_000);
  assert.equal(changesSince({}, NOW_MS), NOW_MS - 7 * 86_400_000);
  assert.equal(changesSince({ since: "2027-01-10", sinceDays: 3 }, Date.parse("2027-01-12")), Date.parse("2027-01-10"), "since wins over sinceDays");
  assert.throws(() => changesSince({ since: "last tuesday" }, NOW_MS), /ISO date or time, like 2026-12-10/);
  assert.throws(() => changesSince({ since: "2099-01-01" }, NOW_MS), /future/);
  assert.throws(() => changesSince({ since: "2000-01-01" }, NOW_MS), /at most 366 days/);
});

test("the app-token client asks Moodle per course and names changed files from the course contents", async () => {
  const seen: Array<{ fn: string; body: URLSearchParams }> = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const fixtures: Record<string, unknown> = {
    core_webservice_get_site_info: { sitename: "Example", userid: 42 },
    core_enrol_get_users_courses: [
      { id: 7, shortname: "ROB101", fullname: "Robotics &amp; AI", startdate: nowSec - 86_400, enddate: nowSec + 86_400 * 90 },
      { id: 8, shortname: "OLD", fullname: "Old", startdate: nowSec - 86_400 * 500, enddate: nowSec - 86_400 * 100 },
    ],
    core_course_check_updates: { instances: [{ contextlevel: "module", id: 701, updates: [{ name: "contentfiles", itemids: [5] }] }], warnings: [] },
    core_course_get_contents: [{
      id: 70, name: "Week 1", section: 1, modules: [{ id: 700, name: "Welcome", modname: "label" }, {
        id: 701, name: "Lecture 1 slides", modname: "resource", url: "https://moodle.example.ac.uk/mod/resource/view.php?id=701",
        contents: [
          { type: "file", filename: "L1 &amp; notes.pdf", timecreated: nowSec - 3600, timemodified: nowSec - 3600 },
          { type: "file", filename: "old.pdf", timecreated: nowSec - 86_400 * 30, timemodified: nowSec - 86_400 * 30 },
          { type: "url", filename: "link", timemodified: nowSec },
        ],
      }],
    }],
  };
  const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = new URLSearchParams(String(init?.body ?? ""));
    const fn = body.get("wsfunction") ?? "";
    seen.push({ fn, body });
    return new Response(JSON.stringify(fixtures[fn] ?? { exception: "x", errorcode: "nofixture", message: fn }));
  }) as typeof globalThis.fetch;
  const moodle = new TokenMoodleClient(new MoodleWsClient({ siteUrl: "https://moodle.example.ac.uk", token: "0123456789abcdef0123456789abcdef", fetch }));
  const sinceMs = Date.now() - 7 * 86_400_000;
  const result = await moodle.changes({ sinceMs, limit: 60 });

  const asked = seen.filter((s) => s.fn === "core_course_check_updates");
  assert.deepEqual(asked.map((s) => [s.body.get("courseid"), s.body.get("tocheck[0][contextlevel]"), s.body.get("tocheck[0][id]"), s.body.get("tocheck[0][since]"), s.body.has("tocheck[1][id]")]),
    [["7", "module", "701", String(Math.floor(sinceMs / 1000)), false]], "only the current course, and not its label");
  assert.equal(result.endedCoursesNotChecked, 1);
  assert.deepEqual(result.courses[0]?.changes[0], {
    moduleId: 701, name: "Lecture 1 slides", type: "resource", section: "Week 1",
    url: "https://moodle.example.ac.uk/mod/resource/view.php?id=701",
    changed: ["files added or changed"], files: ["L1 & notes.pdf"],
  });
  assert.equal(result.courses[0]?.fullname, "Robotics & AI");
});

test("each kind of the student's own activity is left out; a course-level answer never names a module", () => {
  for (const own of ["completion", "outcomes", "ratings", "comments", "submissions", "attempts", "responses", "answers"]) {
    assert.deepEqual(describeChanges([update(1, { name: own })], modules, SINCE), [], own);
  }
  assert.deepEqual(describeChanges([{ contextlevel: "course", id: 1, updates: [{ name: "configuration", timeupdated: SINCE + 1 }] }], modules, SINCE), []);
});

test("updatedAt only comes from a settings change; files only when a file area changed; empty dates are dropped; newest first, undated last", () => {
  const withEmptyDates: ChangeModule[] = [...modules, { id: 5, name: "Page", type: "page", dates: [], files: [{ name: "x.pdf", created: SINCE + 1 }] }];
  const changes = describeChanges([
    update(5, { name: "gradeitems", timeupdated: SINCE + 50 }),
    update(2, { name: "configuration" }),
    update(1, { name: "configuration", timeupdated: SINCE + 10 }),
    update(4, { name: "configuration", timeupdated: SINCE + 20 }),
  ], withEmptyDates, SINCE);
  assert.deepEqual(changes.map((c) => [c.moduleId, c.updatedAt ?? null]), [
    [4, new Date((SINCE + 20) * 1000).toISOString()],
    [1, new Date((SINCE + 10) * 1000).toISOString()],
    [5, null],
    [2, null],
  ]);
  const page = changes.find((c) => c.moduleId === 5);
  assert.equal("files" in (page ?? {}), false, "a grade change lists no files");
  assert.equal("dates" in (page ?? {}), false);
  assert.equal("section" in (page ?? {}), false, "no section known");
  assert.equal("files" in (changes.find((c) => c.moduleId === 2) ?? {}), false, "a settings change alone lists no files");
});

test("one course over the limit is cut to the limit and says so; incomplete holds only what happened", async () => {
  const four = [1, 2, 3, 4].map((id) => update(id, { name: "configuration", timeupdated: SINCE + id }));
  const { d } = deps({ answers: { 10: four } });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, courseIds: [10], limit: 3 });
  assert.equal(result.courses[0]?.changes.length, 3);
  assert.equal(result.changeCount, 3);
  assert.match(result.truncated ?? "", /first 3 changes/);

  const failing = deps({ answers: { 10: new Error("boom") } });
  const failed = await collectChanges(failing.d, { sinceMs: SINCE * 1000, courseIds: [10], limit: 60 });
  assert.deepEqual(Object.keys(failed.incomplete ?? {}), ["failed"]);

  const broken = deps({ courseList: [{ id: 10, shortname: "NOW", fullname: "Now" }], answers: { 10: (ids) => { if (ids.includes(3)) throw new Error("forum broke"); return []; } } });
  const typed = await collectChanges(broken.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(Object.keys(typed.incomplete ?? {}), ["typesNotChecked"]);
});

test("budget edges: exactly enough requests is enough, and the retry counts its requests", async () => {
  const one = [{ id: 10, shortname: "A", fullname: "A" }, { id: 11, shortname: "B", fullname: "B" }];
  const exact = deps({ courseList: one, maxRequests: 4 });
  assert.equal((await collectChanges(exact.d, { sinceMs: SINCE * 1000, limit: 60 })).checkedCourses, 2);

  // The first course needs 2 + 4 type-by-type requests; with 7 allowed, the second course (2 more) doesn't fit.
  const retry = deps({ courseList: one, maxRequests: 7, answers: { 10: (ids) => { if (ids.length > 1) throw new Error("list broke"); return []; } } });
  const result = await collectChanges(retry.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.equal(result.checkedCourses, 1);
  assert.deepEqual(result.incomplete?.notChecked?.map((c) => c.shortname), ["B"]);

  let clock = NOW_MS;
  const atBudget = deps({ courseList: one, budgetMs: 1000, now: () => clock, checkUpdates: async () => { clock += 1000; return []; } });
  assert.equal((await collectChanges(atBudget.d, { sinceMs: SINCE * 1000, limit: 60 })).checkedCourses, 2, "exactly at the time budget still starts the next course");
});

test("a course with no end date is checked; a broken type is listed once per course", async () => {
  const courseList = [{ id: 10, shortname: "N", fullname: "N" }, { id: 12, shortname: "M", fullname: "M", endDate: undefined }];
  const dup: ChangeModule[] = [...modules, { id: 6, name: "Forum 2", type: "forum" }];
  const { d } = deps({ courseList, modules: async () => dup, answers: { 10: (ids) => { if (ids.includes(3)) throw new Error("x"); return []; }, 12: [] } });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.equal(result.totalCourses, 2);
  assert.deepEqual(result.incomplete?.typesNotChecked?.[0]?.courses, ["N", "M"]);
});
