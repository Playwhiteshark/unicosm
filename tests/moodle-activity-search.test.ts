import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  completionFromRendered,
  completionFromState,
  rawStateCompletion,
  searchActivities,
  type RenderedActivityExtras,
  type SearchableActivity,
} from "../src/moodle/activity-search.js";
import { BrowserMoodleClient } from "../src/moodle/browser-client.js";

const SITE = "https://moodle.ucl.ac.uk";
const FIXTURES = path.join("tests", "fixtures");

function renderedExtras(): Record<string, RenderedActivityExtras> {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, "moodle-course-activities-4.5.snapshot.json"), "utf8"));
}

// --- Completion from core_courseformat_get_state ---------------------------

test("course-state completion fields map to complete, pass, fail and incomplete", () => {
  assert.equal(completionFromState(rawStateCompletion({ istrackeduser: true, completionstate: 1, isoverallcomplete: true }), true).state, "complete");
  assert.equal(completionFromState(rawStateCompletion({ istrackeduser: true, completionstate: 2 }), true).state, "complete-pass");
  assert.equal(completionFromState(rawStateCompletion({ istrackeduser: true, completionstate: 3 }), true).state, "complete-fail");
  assert.equal(completionFromState(rawStateCompletion({ istrackeduser: true, completionstate: 0, isoverallcomplete: false }), true).state, "incomplete");
  // String payload values, as some Moodle builds send them.
  assert.equal(completionFromState(rawStateCompletion({ istrackeduser: "1", completionstate: "1" }), true).state, "complete");
  // Moodle 4.3+: overall completion can be true with completionstate still 0 (e.g. completion by other rules).
  assert.equal(completionFromState(rawStateCompletion({ istrackeduser: true, completionstate: 0, isoverallcomplete: true }), true).state, "complete");
});

test("missing completion is not-tracked only when the course carries completion data, otherwise unknown", () => {
  assert.deepEqual(completionFromState(undefined, true), { tracked: false, state: "not-tracked", source: "course-state" });
  assert.deepEqual(completionFromState(undefined, false), { tracked: null, state: "unknown", source: "none" });
  assert.equal(completionFromState(rawStateCompletion({ istrackeduser: false }), true).state, "not-tracked");
  // UCL Moodle: a tracked student, activity without completion enabled -> no completionstate.
  assert.deepEqual(completionFromState(rawStateCompletion({ istrackeduser: true, hascmrestrictions: false }), true), {
    tracked: false,
    state: "not-tracked",
    source: "course-state",
  });
  assert.equal(rawStateCompletion({ name: "x" }), undefined);
});

// --- Completion and dates from the rendered page (real-browser snapshot) ---

test("rendered completion: dropdown done, to do, manual toggles, failed condition and none", () => {
  const extras = renderedExtras();
  const state = (id: string) => completionFromRendered(extras[id]?.completion)?.state;
  assert.equal(state("900201"), "complete");
  assert.deepEqual(completionFromRendered(extras["900201"]?.completion)?.conditions, ["Done: View", "Done: Make a submission"]);
  assert.equal(state("900202"), "incomplete");
  assert.equal(state("900203"), "incomplete");
  assert.equal(state("900204"), "complete");
  assert.equal(state("900205"), undefined);
  assert.equal(state("900206"), "complete-fail");
  assert.equal(state("900207"), undefined);
});

test("rendered activity dates keep Moodle's own labels", () => {
  const extras = renderedExtras();
  assert.deepEqual(extras["900201"]?.dates, ["Opened: Monday, 17 November 2026, 9:00 AM", "Due: Friday, 28 November 2026, 4:00 PM"]);
  assert.deepEqual(extras["900205"]?.dates, ["Opens: Monday, 1 December 2026, 9:00 AM", "Closes: Monday, 8 December 2026, 9:00 AM"]);
  assert.deepEqual(extras["900202"]?.dates, []);
});

// --- Search ranking ----------------------------------------------------------

function activity(overrides: Partial<SearchableActivity>): SearchableActivity {
  return {
    courseId: 1,
    courseShortname: "COMP0001",
    courseName: "Synthetic",
    sectionNumber: 1,
    sectionName: "Week 1",
    moduleId: 1,
    name: "Activity",
    type: "page",
    url: `${SITE}/mod/page/view.php?id=1`,
    text: "",
    completion: { tracked: null, state: "unknown", source: "none" },
    ...overrides,
  };
}

test("search ranks name matches above section and label-text matches, across courses", () => {
  const activities = [
    activity({ courseId: 2, courseShortname: "COMP0205", moduleId: 11, name: "Ethics session 1 - IPAC assessment", type: "lti" }),
    activity({ courseId: 2, courseShortname: "COMP0205", moduleId: 12, name: "Ethics Session 2 - IPAC Assessment", type: "lti" }),
    activity({ courseId: 2, courseShortname: "COMP0205", moduleId: 13, name: "Slides", sectionName: "IPAC peer assessment" }),
    activity({ courseId: 3, courseShortname: "COMP0204", moduleId: 21, name: "Week 9 notes", type: "label", text: "Week 9 notes: remember the IPAC survey." }),
    activity({ courseId: 3, courseShortname: "COMP0204", moduleId: 22, name: "Lab 7" }),
  ];
  const results = searchActivities(activities, "ipac", { limit: 10 });
  assert.deepEqual(results.map((result) => result.moduleId), [11, 12, 13, 21]);
  assert.deepEqual(results.map((result) => result.matchedIn), ["name", "name", "section", "text"]);
  assert.match(results[3]?.snippet ?? "", /IPAC survey/);
});

test("a label whose text matches ranks below a real activity with the same match", () => {
  const results = searchActivities([
    activity({ moduleId: 1, type: "label", name: "IPAC reminder" }),
    activity({ moduleId: 2, type: "lti", name: "IPAC survey" }),
  ], "ipac", { limit: 10 });
  assert.deepEqual(results.map((result) => result.moduleId), [2, 1]);
});

test("search needs every query word, ignores case/accents/punctuation, and finds label-only text with a snippet", () => {
  const activities = [
    activity({ moduleId: 1, name: "Lab 7: Kinematics" }),
    activity({ moduleId: 2, name: "Lab 8" }),
    activity({ moduleId: 3, type: "label", name: "Reminder", text: "Bring your Café card to the kinematics lab next week." }),
  ];
  assert.deepEqual(searchActivities(activities, "LAB-7", { limit: 10 }).map((r) => r.moduleId), [1]);
  const label = searchActivities(activities, "cafe card", { limit: 10 });
  assert.equal(label.length, 1);
  assert.equal(label[0]?.matchedIn, "text");
  assert.match(label[0]?.snippet ?? "", /Café card/);
  assert.deepEqual(searchActivities(activities, "nothing here", { limit: 10 }), []);
});

test("search modname filter and limit", () => {
  const activities = [
    activity({ moduleId: 1, name: "Quiz 1", type: "quiz" }),
    activity({ moduleId: 2, name: "Quiz 1 solutions", type: "resource" }),
    activity({ moduleId: 3, name: "Quiz 2", type: "quiz" }),
  ];
  assert.deepEqual(searchActivities(activities, "quiz", { modnames: ["quiz"], limit: 10 }).map((r) => r.moduleId), [1, 3]);
  assert.equal(searchActivities(activities, "quiz", { limit: 2 }).length, 2);
});

// --- BrowserMoodleClient.findActivity over synthetic multi-course state ----

function clientWithCourses(states: Record<number, unknown>, failing: Record<number, string> = {}) {
  const client = new BrowserMoodleClient({
    siteUrl: SITE,
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: false,
  }) as any;
  client.courses = async () => [
    { id: 101, shortname: "COMP0205", fullname: "Mechatronics (synthetic)", endDate: 0 },
    { id: 102, shortname: "COMP0204", fullname: "Programming (synthetic)", endDate: 0 },
    { id: 103, shortname: "OLD0001", fullname: "Old course (synthetic)", endDate: 1 },
  ];
  client.ajax = async (method: string, args: { courseid: number }) => {
    assert.equal(method, "core_courseformat_get_state");
    if (failing[args.courseid]) throw new Error(failing[args.courseid]);
    return JSON.stringify(states[args.courseid] ?? { section: [], cm: [] });
  };
  return client as BrowserMoodleClient;
}

const COMP0205_STATE = {
  section: [
    { id: "500", section: 0, title: "General", cmlist: ["8000"] },
    { id: "501", section: 4, title: "Seminars on Ethics in Robotics and AI", cmlist: ["8520410", "8520415", "8520416"] },
  ],
  cm: [
    { id: "8000", name: "Announcements", module: "forum", sectionid: "500", sectionnumber: 0, url: `${SITE}/mod/forum/view.php?id=8000`, visible: true, uservisible: true },
    { id: "8520410", name: "Ethics session 1 - IPAC assessment", module: "lti", sectionid: "501", sectionnumber: 4, url: `${SITE}/mod/lti/view.php?id=8520410`, visible: true, uservisible: true, istrackeduser: true, completionstate: 1, isoverallcomplete: true },
    { id: "8520415", name: "Ethics Session 2 - IPAC Assessment", module: "lti", sectionid: "501", sectionnumber: 4, url: `${SITE}/mod/lti/view.php?id=8520415`, visible: true, uservisible: true, istrackeduser: true, completionstate: 0, isoverallcomplete: false },
    { id: "8520416", name: "Hidden IPAC draft", module: "lti", sectionid: "501", sectionnumber: 4, url: `${SITE}/mod/lti/view.php?id=8520416`, visible: false, uservisible: false },
  ],
};

test("findActivity returns both IPAC activities in one call with completion, skipping hidden ones", async () => {
  const client = clientWithCourses({ 101: COMP0205_STATE });
  const result = await client.findActivity({ query: "ipac", limit: 20 });
  assert.equal(result.searchedCourses, 3);
  assert.equal(result.totalCourses, 3);
  assert.equal(result.incomplete, undefined);
  assert.deepEqual(result.results.map((r) => [r.moduleId, r.courseShortname, r.sectionName, r.type, r.completion?.state]), [
    [8520410, "COMP0205", "Seminars on Ethics in Robotics and AI", "lti", "complete"],
    [8520415, "COMP0205", "Seminars on Ethics in Robotics and AI", "lti", "incomplete"],
  ]);
  assert.equal(result.results[1]?.url, `${SITE}/mod/lti/view.php?id=8520415`);
  // The forum has no completion fields in a course that has some: not tracked.
  const forum = await client.findActivity({ query: "announcements", limit: 5 });
  assert.equal(forum.results[0]?.completion?.state, "not-tracked");
});

test("findActivity reports a failing course as incomplete instead of no match", async () => {
  const client = clientWithCourses({ 101: COMP0205_STATE }, { 102: "Moodle AJAX method core_courseformat_get_state failed." });
  const result = await client.findActivity({ query: "ipac", limit: 20 });
  assert.equal(result.results.length, 2);
  assert.equal(result.searchedCourses, 2);
  assert.deepEqual(result.incomplete?.failed?.map((entry) => entry.shortname), ["COMP0204"]);
});

test("findActivity surfaces session failures rather than skipping every course", async () => {
  const client = clientWithCourses({}, { 101: "UCL Moodle browser session is not authenticated. Run ..." });
  await assert.rejects(() => client.findActivity({ query: "ipac", limit: 20 }), /not authenticated/);
});

test("findActivity refuses course IDs that are not enrolled", async () => {
  const client = clientWithCourses({ 101: COMP0205_STATE });
  await assert.rejects(() => client.findActivity({ query: "ipac", courseIds: [101, 999], limit: 20 }), /Not enrolled Moodle courses: 999/);
  const narrowed = await client.findActivity({ query: "ipac", courseIds: [101], limit: 20 });
  assert.equal(narrowed.totalCourses, 1);
});

test("outline exposes completion per activity and none for labels", async () => {
  const client = clientWithCourses({ 101: COMP0205_STATE }) as any;
  client.renderedModuleDetails = async () => new Map();
  const outline = await client.outline(101);
  const modules = outline.sections.flatMap((section: { modules: unknown[] }) => section.modules) as Array<{ id: number; completion?: { state: string } }>;
  assert.equal(modules.find((module) => module.id === 8520410)?.completion?.state, "complete");
  assert.equal(modules.find((module) => module.id === 8520415)?.completion?.state, "incomplete");
  assert.equal(modules.find((module) => module.id === 8000)?.completion?.state, "not-tracked");
  assert.match(outline.notes[0], /not-tracked/);
});

test("outline adds rendered dates and fills unknown completion from the rendered page", async () => {
  const extras = renderedExtras();
  const client = clientWithCourses({
    101: {
      section: [{ id: "600", section: 9, title: "Week 9", cmlist: ["900201", "900205", "900207"] }],
      cm: [
        { id: "900201", name: "Coursework 2 (synthetic)", module: "assign", sectionid: "600", sectionnumber: 9, url: `${SITE}/mod/assign/view.php?id=900201`, visible: true, uservisible: true },
        { id: "900205", name: "Practice quiz (synthetic)", module: "quiz", sectionid: "600", sectionnumber: 9, url: `${SITE}/mod/quiz/view.php?id=900205`, visible: true, uservisible: true },
        { id: "900207", name: "Week 9 label", module: "label", sectionid: "600", sectionnumber: 9, visible: true, uservisible: true },
      ],
    },
  }) as any;
  client.renderedModuleDetails = async () => new Map([
    [900201, { id: 900201, name: "Coursework 2 (synthetic)", description: "", links: [], extras: extras["900201"] }],
    [900205, { id: 900205, name: "Practice quiz (synthetic)", description: "", links: [], extras: extras["900205"] }],
    [900207, { id: 900207, name: "Week 9 covers ...", description: "Week 9 covers the IPAC peer assessment.", links: [] }],
  ]);
  const outline = await client.outline(101);
  const modules = outline.sections[0].modules as Array<{ id: number; completion?: { state: string }; dates?: string[] }>;
  assert.equal(modules[0]?.completion?.state, "complete");
  assert.deepEqual(modules[0]?.dates, ["Opened: Monday, 17 November 2026, 9:00 AM", "Due: Friday, 28 November 2026, 4:00 PM"]);
  assert.equal(modules[1]?.completion?.state, "unknown");
  assert.equal(modules[1]?.dates?.[1], "Closes: Monday, 8 December 2026, 9:00 AM");
  assert.equal(modules[2]?.completion, undefined);
});

const browserChannel = process.env.UCL_TEST_BROWSER_CHANNEL;

test(
  "production activity-extras extractor reproduces the committed snapshot in a real browser",
  { skip: browserChannel ? false : "set UCL_TEST_BROWSER_CHANNEL (e.g. msedge) to run the real-browser extractor check" },
  async () => {
    const { activityExtrasFromFixtureHtml } = await import("./activity-browser.js");
    const live = await activityExtrasFromFixtureHtml(path.join(FIXTURES, "moodle-course-activities-4.5.html"), browserChannel!);
    assert.deepEqual(live, renderedExtras());
  },
);
