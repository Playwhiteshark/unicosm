import assert from "node:assert/strict";
import { test } from "node:test";
import * as z from "zod/v4";

import { changesSince, collectChanges, MOODLE_CHANGES_INPUT, describeChanges, reasonOf, safeLink, startOfDayIn, updateCheckFrom, type ChangeModule, type ChangesDeps, type CourseInfo, type RawUpdateInstance } from "../src/moodle/changes.js";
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
  assert.deepEqual(a?.changed, ["grading record updated (a mark may be out: check moodle_course_grades)", "entries"]);
  assert.deepEqual(b?.changed, ["files in the description added or changed", "files added or changed"]);
  assert.deepEqual(b?.files, ["new.pdf", "edited.pdf"], "another file area of the activity names its files");
});

type Answer = RawUpdateInstance[] | Error | ((ids: number[]) => RawUpdateInstance[]);

function deps(overrides: Partial<ChangesDeps> & { courseList?: CourseInfo[]; answers?: Record<number, Answer> } = {}) {
  const calls: string[] = [];
  const courseList = overrides.courseList ?? [
    { id: 10, shortname: "NOW", fullname: "Current", startDate: SINCE - 86_400 * 60, endDate: SINCE + 86_400 * 60 },
    { id: 11, shortname: "OLD", fullname: "Last year", startDate: SINCE - 86_400 * 400, endDate: SINCE - 86_400 * 90 },
    { id: 12, shortname: "OPEN", fullname: "No end date", endDate: 0 },
  ];
  const answers = overrides.answers ?? { 10: [update(1, { name: "configuration", timeupdated: SINCE + 5 })], 12: [update(4, { name: "completion" })] };
  const d: ChangesDeps = {
    courses: async () => courseList,
    modules: async (courseId) => { calls.push(`modules:${courseId}`); return { modules }; },
    checkUpdates: async (courseId, ids, since) => {
      calls.push(`check:${courseId}:${ids.join(",")}:${since}`);
      const answer = answers[courseId] ?? [];
      if (answer instanceof Error) throw answer;
      return { instances: typeof answer === "function" ? answer(ids) : answer, warnings: [] };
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

  const labelsOnly = deps({ modules: async () => ({ modules: [{ id: 50, name: "Welcome", type: "label" }] }) });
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
  assert.deepEqual(noRoom.incomplete?.notChecked?.map((c) => c.courseId), [20], "no room to ask four types on their own: left for a later call, not blamed on Moodle");
  assert.equal(noRoom.incomplete?.failed, undefined);

  let clock = NOW_MS;
  const slow = deps({ courseList: many, budgetMs: 1000, now: () => clock, checkUpdates: async () => { clock += 600; return { instances: [], warnings: [] }; } });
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
  assert.match(result.truncated ?? "", /first 4 of 8 changes are listed; some or all changes in OPEN are left out/);
  assert.equal(result.changesFound, 8);
  const exact = await collectChanges(deps({ answers: { 10: lots } }).d, { sinceMs: SINCE * 1000, limit: 4 });
  assert.equal("truncated" in exact, false, "exactly the limit is not cut");
});

test("since comes from an ISO date or sinceDays, and odd values are refused with the fix", () => {
  assert.equal(changesSince({ sinceDays: 3 }, NOW_MS), NOW_MS - 3 * 86_400_000);
  assert.equal(changesSince({}, NOW_MS), NOW_MS - 7 * 86_400_000);
  assert.equal(changesSince({ since: "2027-01-10", sinceDays: 3 }, Date.parse("2027-01-12")), Date.parse("2027-01-10"), "since wins over sinceDays");
  assert.throws(() => changesSince({ since: "last tuesday" }, NOW_MS), /must be a date like 2026-12-10 \(the start of that day, UTC\)/);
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
  for (const own of ["completion", "outcomes", "ratings", "comments", "submissions", "attempts", "responses", "attemptsfinished", "attemptsunfinished", "tracks", "questionattempts", "pagesviewed", "timers"]) {
    assert.deepEqual(describeChanges([update(1, { name: own })], modules, SINCE), [], own);
  }
  const typed: ChangeModule[] = [{ id: 7, name: "Pick a slot", type: "choice" }, { id: 8, name: "Lesson 1", type: "lesson" }, { id: 9, name: "Survey", type: "feedback" }];
  const kept = describeChanges([update(7, { name: "answers" }), update(8, { name: "answers" }), update(9, { name: "answers" })], typed, SINCE);
  assert.deepEqual(kept.map((c) => [c.moduleId, c.changed]), [[8, ["answers"]]], "a lesson's answers are its content; a choice's or feedback's are the student's own");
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
  assert.match(result.truncated ?? "", /first 3 of 4 changes.*in NOW/);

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
  const atBudget = deps({ courseList: one, budgetMs: 1000, now: () => clock, checkUpdates: async () => { clock += 1000; return { instances: [], warnings: [] }; } });
  assert.equal((await collectChanges(atBudget.d, { sinceMs: SINCE * 1000, limit: 60 })).checkedCourses, 2, "exactly at the time budget still starts the next course");
});

test("a course with no end date is checked; a broken type is listed once per course", async () => {
  const courseList = [{ id: 10, shortname: "N", fullname: "N" }, { id: 12, shortname: "M", fullname: "M", endDate: undefined }];
  const dup: ChangeModule[] = [...modules, { id: 6, name: "Forum 2", type: "forum" }];
  const { d } = deps({ courseList, modules: async () => ({ modules: dup }), answers: { 10: (ids) => { if (ids.includes(3)) throw new Error("x"); return []; }, 12: [] } });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.equal(result.totalCourses, 2);
  assert.deepEqual(result.incomplete?.typesNotChecked?.[0]?.courses, ["N", "M"]);
});

test("only a content file area names files; Moodle's generated page copy isn't a file; more than 20 are counted", () => {
  const many: ChangeModule[] = [
    { id: 30, name: "Notes", type: "page", files: [{ name: "index.html", modified: SINCE + 5 }, { name: "figure.png", created: SINCE + 5 }, { name: "at-cutoff.pdf", created: SINCE, modified: SINCE }, { name: "undated.pdf" }] },
    { id: 31, name: "Folder", type: "folder", files: Array.from({ length: 23 }, (_, i) => ({ name: `f${i}.pdf`, created: SINCE + i + 1 })) },
  ];
  const [intro] = describeChanges([update(30, { name: "introfiles" })], many, SINCE);
  assert.equal("files" in (intro ?? {}), false, "a description file isn't one of the outline's files");
  const [page, folder] = describeChanges([update(30, { name: "contentfiles" }), update(31, { name: "contentfiles" })], many, SINCE);
  assert.deepEqual(page?.files, ["figure.png"], "not index.html, not a file from exactly the cutoff, not an undated one");
  assert.equal(folder?.files?.length, 20);
  assert.equal(folder?.moreFiles, 3);
  assert.equal("moreFiles" in (page ?? {}), false);
});

test("links carrying a key or token, or that aren't web addresses, are left out; error text loses query strings and key-like runs", async () => {
  assert.equal(safeLink("https://m.example/mod/page/view.php?id=4#top"), "https://m.example/mod/page/view.php?id=4");
  for (const bad of ["https://m.example/pluginfile.php/1/a.pdf?token=abc", "https://m.example/x?sesskey=1", "https://u:p@m.example/", "javascript:alert(1)", "not a url", undefined]) {
    assert.equal(safeLink(bad), undefined, String(bad));
  }
  const [change] = describeChanges([update(1, { name: "configuration" })], [{ id: 1, name: "A", type: "url", url: "https://m.example/mod/url/view.php?id=1&wstoken=0123" }], SINCE);
  assert.equal("url" in (change ?? {}), false);

  assert.equal(reasonOf(new Error("Failed at https://m.example/webservice/rest/server.php?wstoken=0123456789abcdef with key 0123456789abcdef0123456789abcdef")),
    "Failed at https://m.example/webservice/rest/server.php with key [hidden]");
  assert.equal(reasonOf(new Error("array_keys(): Argument #1 must be of type array, mysqli_native_moodle_recordset given")),
    "array_keys(): Argument #1 must be of type array, mysqli_native_moodle_recordset given", "class names stay readable");
  assert.equal(reasonOf("token 4f1c2a9be07d43aa8c51d2e6"), "token [hidden]");
  const { d } = deps({ answers: { 10: new Error("denied https://m.example/a?sesskey=SECRETSECRET\n\tagain") } });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, courseIds: [10], limit: 60 });
  assert.doesNotMatch(JSON.stringify(result), /SECRET|sesskey/);
});

test("a connection problem is the course's, never an activity type's; a later course of that type is still checked", async () => {
  let calls = 0;
  const flaky = (ids: number[]) => {
    calls += 1;
    if (calls === 1) throw new MoodleWsError("Moodle did not answer within 25 s.", "timeout");
    return ids.includes(3) ? [update(3, { name: "discussions" })] : [];
  };
  const { d } = deps({ answers: { 10: flaky, 12: flaky }, isTransient: (error) => error instanceof MoodleWsError && error.code === "timeout" });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(result.incomplete?.failed?.map((f) => [f.courseId, f.reason]), [[10, "Moodle did not answer within 25 s."]]);
  assert.equal(result.incomplete?.typesNotChecked, undefined);
  assert.deepEqual(result.courses.map((c) => [c.courseId, c.changes.map((x) => x.moduleId)]), [[12, [3]]], "the next course's forum is checked");

  let n = 0;
  const midRetry = deps({ courseList: [{ id: 10, shortname: "A", fullname: "A" }], isTransient: (e) => e instanceof MoodleWsError && e.code === "network",
    answers: { 10: () => { n += 1; if (n === 1) throw new Error("plugin broke"); if (n === 2) throw new MoodleWsError("Could not reach Moodle", "network"); return []; } } });
  const retry = await collectChanges(midRetry.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(retry.incomplete?.failed?.map((f) => f.reason), ["Could not reach Moodle"]);
  assert.equal(retry.incomplete?.typesNotChecked, undefined);
});

test("a course with one activity type isn't asked twice; the same refusal in the first courses ends the call once", async () => {
  const one = deps({ courseList: [{ id: 10, shortname: "A", fullname: "A" }], modules: async () => ({ modules: [modules[2]!] }), answers: { 10: new Error("x") } });
  await collectChanges(one.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(one.calls.filter((c) => c.startsWith("check")), [`check:10:3:${SINCE}`]);

  const refused = deps({ answers: { 10: new Error("Access control exception (accessexception)"), 12: new Error("Access control exception (accessexception)") } });
  await assert.rejects(collectChanges(refused.d, { sinceMs: SINCE * 1000, limit: 60 }), /Moodle refused the update check in every course tried \(2\): Access control exception/);
  const different = deps({ answers: { 10: new Error("one thing"), 12: new Error("another") } });
  assert.equal((await collectChanges(different.d, { sinceMs: SINCE * 1000, limit: 60 })).incomplete?.failed?.length, 2);
});

test("Moodle's warnings about skipped activities are reported per course with their names, except hidden ones", async () => {
  const { d } = deps({
    courseList: [{ id: 10, shortname: "A", fullname: "A" }],
    checkUpdates: async () => ({
      instances: [update(1, { name: "configuration", timeupdated: SINCE + 1 })],
      warnings: [
        { item: "module", itemid: 99, warningcode: "missingcallback", message: "x" },
        { item: "module", itemid: 2, warningcode: "missingcallback", message: "x" },
        { item: "module", itemid: 3, warningcode: "nonuservisible", message: "x" },
      ],
    }),
  });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(result.incomplete?.skippedByMoodle, [{ courseId: 10, shortname: "A", warning: "missingcallback", activities: [{ moduleId: 99 }, { moduleId: 2, name: "Lecture notes", type: "resource" }] }]);
  assert.match(result.incomplete?.skippedNote ?? "", /may be missing/);
  assert.equal(result.changeCount, 1);
  assert.throws(() => updateCheckFrom({ warnings: [] }), /without a list of activities/);
  assert.throws(() => updateCheckFrom(null), /without a list/);
  assert.deepEqual(updateCheckFrom({ instances: [] }), { instances: [], warnings: [] });
});

test("the request budget counts requests actually sent when the client can say, and the time budget covers the course list", async () => {
  let sent = 0;
  const many = Array.from({ length: 4 }, (_, i) => ({ id: 20 + i, shortname: `C${i}`, fullname: `Course ${i}` }));
  const { d } = deps({ courseList: many, maxRequests: 9, requestsMade: () => sent,
    courses: async () => { sent += 2; return many; },
    modules: async () => { sent += 1; return { modules }; },
    checkUpdates: async () => { sent += 3; return { instances: [], warnings: [] }; }, // each check retried twice
  });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  // 2 for the list, 4 for each course (1 outline + 3 sent for one retried check): after 6, a course needing 2 more still fits 9; after 10, none does.
  assert.equal(result.checkedCourses, 2);
  assert.deepEqual(result.incomplete?.notChecked?.map((c) => c.courseId), [22, 23]);
  const logical = deps({ courseList: many, maxRequests: 9 });
  assert.equal((await collectChanges(logical.d, { sinceMs: SINCE * 1000, limit: 60 })).checkedCourses, 4, "counted calls alone (2 per course) would let all four through");

  let clock = NOW_MS;
  const slowList = deps({ courseList: many, budgetMs: 1000, now: () => clock, courses: async () => { clock += 2000; return many; } });
  assert.equal((await collectChanges(slowList.d, { sinceMs: SINCE * 1000, limit: 60 })).checkedCourses, 0, "a slow course list uses up the time budget too");
});

test("sections that didn't load are named, and the rest of the course is still checked", async () => {
  const { d } = deps({ courseList: [{ id: 10, shortname: "A", fullname: "A" }], modules: async () => ({ modules, missingSections: [4, 5] }) });
  const result = await collectChanges(d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.equal(result.checkedCourses, 1);
  assert.deepEqual(result.incomplete?.partialCourses, [{ courseId: 10, shortname: "A", missingSections: [4, 5] }]);
  assert.match(result.incomplete?.partialNote ?? "", /didn't load/);
});

test("since: a date is the start of that day in the university's time zone, strict calendar dates, offsets required", () => {
  const now = Date.parse("2027-07-10T12:00:00Z");
  assert.equal(changesSince({ since: "2027-07-01" }, now, "Europe/London"), Date.parse("2027-06-30T23:00:00Z"), "London summer time");
  assert.equal(changesSince({ since: "2027-01-05" }, Date.parse("2027-01-10T00:00:00Z"), "Europe/London"), Date.parse("2027-01-05T00:00:00Z"));
  assert.equal(changesSince({ since: "2027-03-28" }, now, "Europe/London"), Date.parse("2027-03-28T00:00:00Z"), "the night the clocks change");
  assert.equal(changesSince({ since: "2027-07-10" }, Date.parse("2027-07-09T23:30:00Z"), "Europe/London"), Date.parse("2027-07-09T23:00:00Z"), "today just after midnight in London is not the future");
  assert.equal(changesSince({ since: "2027-07-01T09:00:00+02:00" }, now), Date.parse("2027-07-01T07:00:00Z"));
  for (const bad of ["2027-02-30", "07/01/2027", "2027", "Jul 2027", "2027-07-01T09:00:00", "2027-07-01 09:00Z"]) {
    assert.throws(() => changesSince({ since: bad }, now, "Europe/London"), /must be a date like/, bad);
  }
  assert.throws(() => changesSince({ since: "2027-07-10T12:10:00Z" }, now), /future/);
  assert.doesNotThrow(() => changesSince({ since: "2027-07-10T12:04:00Z" }, now), "a few minutes of clock difference is allowed");
  assert.equal(startOfDayIn(2027, 7, 1, "Asia/Tokyo"), Date.parse("2027-06-30T15:00:00Z"));
});

test("edges found by mutation testing: grace window, two-type retry, budget inside the retry, warnings per course, schema bounds", async () => {
  const grace = deps({ courseList: [
    { id: 10, shortname: "RECENT", fullname: "Ended 30 days before", endDate: SINCE - 86_400 * 30 },
    { id: 11, shortname: "EDGE", fullname: "Ended exactly 60 days before", endDate: SINCE - 86_400 * 60 },
    { id: 12, shortname: "LONG", fullname: "Ended 61 days before", endDate: SINCE - 86_400 * 61 },
  ] });
  const graced = await collectChanges(grace.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(grace.calls.filter((c) => c.startsWith("modules")), ["modules:10", "modules:11"], "marks can still come after a course ends");
  assert.equal(graced.endedCoursesNotChecked, 1);

  // Two types (assign, resource): the course is retried type by type.
  let n = 0;
  const two = deps({ courseList: [{ id: 10, shortname: "A", fullname: "A" }], modules: async () => ({ modules: [modules[0]!, modules[1]!] }),
    answers: { 10: (ids) => { n += 1; if (n === 1) throw new Error("plugin broke"); return ids.includes(2) ? [update(2, { name: "contentfiles" })] : []; } } });
  const retried = await collectChanges(two.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.equal(n, 3);
  assert.deepEqual(retried.courses[0]?.changes.map((c) => c.moduleId), [2]);
  assert.equal(retried.incomplete, undefined);
  assert.equal("changesFound" in retried, false, "nothing cut, no changesFound");

  // The budget runs out between two per-type requests: the course is left for later, not half reported.
  let clock = NOW_MS;
  let m = 0;
  const midway = deps({ courseList: [{ id: 10, shortname: "A", fullname: "A" }], budgetMs: 1500, now: () => clock,
    answers: { 10: () => { m += 1; clock += 1000; if (m === 1) throw new Error("plugin broke"); return [update(1, { name: "configuration" })]; } } });
  const ranOut = await collectChanges(midway.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(ranOut.incomplete?.notChecked?.map((c) => c.courseId), [10]);
  assert.equal(ranOut.checkedCourses, 0);
  assert.deepEqual(ranOut.courses, []);
  assert.equal(ranOut.incomplete?.typesNotChecked, undefined);

  // Warnings are grouped per course and code, at most 20 activities each; an empty missing-section list is nothing.
  const many = Array.from({ length: 25 }, (_, i) => ({ item: "module", itemid: 100 + i, warningcode: "missingcallback" }));
  const warn = deps({ courseList: [{ id: 10, shortname: "A", fullname: "A" }, { id: 12, shortname: "B", fullname: "B" }],
    modules: async () => ({ modules, missingSections: [] }),
    checkUpdates: async (courseId) => ({ instances: [], warnings: courseId === 10 ? [...many, { itemid: 5, warningcode: "other" }, { warningcode: "nocm" }] : [{ itemid: 7, warningcode: "missingcallback" }] }) });
  const warned = await collectChanges(warn.d, { sinceMs: SINCE * 1000, limit: 60 });
  assert.deepEqual(warned.incomplete?.skippedByMoodle?.map((w) => [w.shortname, w.warning, w.activities.length]),
    [["A", "missingcallback", 20], ["A", "other", 1], ["A", "nocm", 0], ["B", "missingcallback", 1]]);
  assert.equal(warned.incomplete?.partialCourses, undefined);

  const schema = z.object(MOODLE_CHANGES_INPUT);
  assert.deepEqual(schema.parse({}), { sinceDays: 7, limit: 60 });
  for (const ok of [{ since: "2026" }, { since: "x".repeat(40) }, { sinceDays: 1 }, { sinceDays: 120 }, { courseIds: [1] }, { courseIds: Array.from({ length: 30 }, (_, i) => i + 1) }, { limit: 1 }, { limit: 200 }]) {
    assert.equal(schema.safeParse(ok).success, true, JSON.stringify(ok).slice(0, 60));
  }
  for (const bad of [{ since: "202" }, { since: "x".repeat(41) }, { sinceDays: 0 }, { sinceDays: 121 }, { sinceDays: 1.5 }, { courseIds: [] }, { courseIds: [0] }, { courseIds: Array.from({ length: 31 }, (_, i) => i + 1) }, { limit: 0 }, { limit: 201 }]) {
    assert.equal(schema.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 60));
  }
});

test("dates and text: anchors, fractions, exact limits, plain http addresses and user-only credentials", () => {
  const now = Date.parse("2027-07-10T12:00:00Z");
  for (const bad of ["x2027-07-01", "2027-07-01x", "2027-07-01T09:00:00Zjunk", "x2027-07-01T09:00:00Z", "2027-07-01T09:00:00.1234Z", "2027-07-01T09:00:00.Z"]) {
    assert.throws(() => changesSince({ since: bad }, now), /must be a date like/, bad);
  }
  assert.equal(changesSince({ since: "2027-07-01T09:00:00.5Z" }, now), Date.parse("2027-07-01T09:00:00.500Z"));
  assert.equal(changesSince({ since: "2027-07-01T09:00Z" }, now), Date.parse("2027-07-01T09:00:00Z"));
  assert.equal(changesSince({ since: " 2027-07-01 " }, now), Date.parse("2027-07-01T00:00:00Z"), "spaces around are fine; UTC by default");
  assert.equal(changesSince({ since: "2027-07-10T12:05:00Z" }, now), now + 5 * 60_000, "exactly the allowed clock difference");
  assert.equal(changesSince({ since: new Date(now - 366 * 86_400_000).toISOString() }, now), now - 366 * 86_400_000, "exactly 366 days back");
  assert.equal(changesSince({ since: "2027-07-01", sinceDays: 3 }, now), Date.parse("2027-07-01T00:00:00Z"), "since wins");
  assert.equal(changesSince({ sinceDays: 3 }, now), now - 3 * 86_400_000);
  assert.equal(changesSince({}, now), now - 7 * 86_400_000);

  assert.equal(reasonOf(new Error("at http://m.example/x.php?sesskey=abc ok")), "at http://m.example/x.php ok");
  assert.equal(reasonOf("  spaced\n\tout  "), "spaced out");
  assert.equal(reasonOf("y".repeat(300)).length, 200);
  assert.equal(safeLink("https://user@m.example/x"), undefined);
  assert.equal(safeLink("https://:pw@m.example/x"), undefined);
  assert.equal(safeLink("http://m.example/mod/url/view.php?id=3"), "http://m.example/mod/url/view.php?id=3");
});
