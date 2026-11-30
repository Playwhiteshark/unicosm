import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { BrowserMoodleClient } from "../src/moodle/browser-client.js";
import {
  buildCourseGradeReport,
  GRADE_FEEDBACK_MAX_CHARS,
  type GradeReportItem,
  type GradeReportPageSnapshot,
} from "../src/moodle/grades.js";

const SITE = "https://moodle.ucl.ac.uk";
const FIXTURE_HTML = path.join("tests", "fixtures", "moodle-grade-report-4.5.html");
const FIXTURE_SNAPSHOT = path.join("tests", "fixtures", "moodle-grade-report-4.5.snapshot.json");
const OPTIONS = { courseId: 900001, siteUrl: SITE, retrievedAt: "2026-11-30T12:00:00.000Z" };

function snapshot(): GradeReportPageSnapshot {
  return JSON.parse(fs.readFileSync(FIXTURE_SNAPSHOT, "utf8")) as GradeReportPageSnapshot;
}

function item(items: GradeReportItem[], id: number): GradeReportItem {
  const found = items.find((candidate) => candidate.itemId === id);
  assert.ok(found, `grade item ${id} missing`);
  return found;
}

test("parses the synthetic Moodle 4.5 user report into categories, items and totals", () => {
  const report = buildCourseGradeReport(snapshot(), OPTIONS);

  assert.equal(report.status, "complete");
  assert.deepEqual(report.warnings, []);
  assert.equal(report.source.url, `${SITE}/grade/report/user/index.php?id=900001`);
  assert.deepEqual(report.columns, ["weight", "grade", "range", "percentage", "feedback", "contributiontocoursetotal"]);
  assert.deepEqual(
    report.categories.map((category) => [category.categoryId, category.name, category.depth, category.path]),
    [
      [2, "Summative coursework", 2, ["Summative coursework"]],
      [3, "Formative (IPAC)", 2, ["Formative (IPAC)"]],
      [4, "Week 2 practice", 3, ["Formative (IPAC)", "Week 2 practice"]],
    ],
  );
  assert.deepEqual(report.counts, { gradeItems: 8, graded: 4, notShown: 2, hiddenUntilRelease: 1, errors: 1 });

  const coursework = item(report.items, 101);
  assert.equal(coursework.kind, "activity");
  assert.equal(coursework.activityType, "assign");
  // The activity URL is rebuilt with only the activity ID.
  assert.equal(coursework.activityUrl, `${SITE}/mod/assign/view.php?id=5001`);
  assert.deepEqual(coursework.categoryPath, ["Summative coursework"]);
  assert.deepEqual(coursework.weight, { display: "40.00 %", percent: 40 });
  assert.deepEqual(coursework.grade, { state: "graded", display: "68.00", value: 68, unit: "points", pass: true });
  assert.deepEqual(coursework.range, { display: "0.00–100.00", min: 0, max: 100 });
  assert.deepEqual(coursework.percentage, { display: "68.00 %", value: 68 });
  assert.deepEqual(coursework.contributionToCourseTotal, { display: "27.20 %", value: 27.2 });
  assert.equal(
    coursework.feedback,
    "Clear derivation of the controller.\nJustify the gains with a step response; see the marked script.",
  );
});

test("distinguishes a real zero from a grade Moodle does not show", () => {
  const report = buildCourseGradeReport(snapshot(), OPTIONS);

  const zero = item(report.items, 102);
  assert.deepEqual(zero.grade, { state: "graded", display: "0.00", value: 0, unit: "points", pass: false });
  assert.equal(zero.feedback, null);

  const pending = item(report.items, 103);
  assert.deepEqual(pending.grade, { state: "not-shown", display: "-", value: null });
  assert.deepEqual(pending.weight, { display: "50.00 %", percent: 50, aggregationStatus: "empty" });
  assert.deepEqual(pending.percentage, { display: "-", value: null });

  const hidden = item(report.items, 104);
  assert.equal(hidden.grade?.state, "hidden-until-release");
  assert.equal(hidden.grade?.value, null);
});

test("keeps scale, error and excluded items as Moodle shows them", () => {
  const report = buildCourseGradeReport(snapshot(), OPTIONS);

  const scale = item(report.items, 105);
  assert.equal(scale.kind, "manual");
  assert.equal(scale.activityUrl, undefined);
  assert.deepEqual(scale.grade, { state: "graded-text", display: "Merit", value: null });
  assert.deepEqual(scale.range, { display: "Fail–Distinction", min: null, max: null });
  assert.deepEqual(scale.weight, { display: "0.00 %", percent: 0, aggregationStatus: "excluded" });
  assert.equal(scale.feedback, "Good structure.\nCite more sources.");

  const error = item(report.items, 106);
  assert.equal(error.kind, "calculated");
  assert.deepEqual(error.grade, { state: "error", display: "Error", value: null });
});

test("reports formative external tools and nested category totals without reinterpreting them", () => {
  const report = buildCourseGradeReport(snapshot(), OPTIONS);

  const ipac = item(report.items, 201);
  assert.equal(ipac.kind, "activity");
  assert.equal(ipac.activityType, "lti");
  assert.equal(ipac.typeLabel, "External tool");
  assert.deepEqual(ipac.categoryPath, ["Formative (IPAC)"]);

  // A link to another host is never returned or used to classify the item.
  const offsite = item(report.items, 301);
  assert.equal(offsite.activityUrl, undefined);
  assert.equal(offsite.activityType, undefined);
  assert.deepEqual(offsite.categoryPath, ["Formative (IPAC)", "Week 2 practice"]);
  assert.deepEqual(offsite.weight, { display: "-", percent: null, aggregationStatus: "excluded" });

  const nestedTotal = item(report.items, 390);
  assert.equal(nestedTotal.kind, "category-total");
  assert.equal(nestedTotal.categoryId, 4);
  assert.equal(nestedTotal.aggregation, "Natural");
  assert.equal(nestedTotal.grade?.state, "not-shown");

  const formativeTotal = item(report.items, 290);
  assert.equal(formativeTotal.kind, "category-total");
  assert.equal(formativeTotal.categoryId, 3);
  assert.deepEqual(formativeTotal.weight, { display: "0.00 %", percent: 0 });

  const summativeTotal = item(report.items, 190);
  assert.equal(summativeTotal.kind, "category-total");
  assert.equal(summativeTotal.aggregation, "Weighted mean of grades");

  assert.equal(report.courseTotal?.itemId, 999);
  assert.equal(report.courseTotal?.kind, "course-total");
  assert.deepEqual(report.courseTotal?.categoryPath, []);
  assert.deepEqual(report.courseTotal?.grade, { state: "graded", display: "54.40", value: 54.4, unit: "points" });
});

test("never returns the Moodle user ID or feedback file URLs", () => {
  const text = JSON.stringify(buildCourseGradeReport(snapshot(), OPTIONS));
  assert.equal(text.includes("4242"), false);
  assert.equal(text.includes("pluginfile.php"), false);
  assert.equal(text.includes("action=grading"), false);
});

test("bounds feedback and flags truncation", () => {
  const value = snapshot();
  const row = value.rows.find((candidate) => candidate.cells.some((cell) => cell.id === "row_101_4242"));
  const feedback = row?.cells.find((cell) => cell.column === "feedback");
  assert.ok(feedback);
  feedback.lines = ["x".repeat(GRADE_FEEDBACK_MAX_CHARS + 50)];
  const report = buildCourseGradeReport(value, OPTIONS);
  const coursework = item(report.items, 101);
  assert.equal(coursework.feedback?.length, GRADE_FEEDBACK_MAX_CHARS);
  assert.equal(coursework.feedbackTruncated, true);
});

test("marks truncated or unrecognised reports as partial", () => {
  const value = snapshot();
  value.totalRowCount = value.rows.length + 5;
  value.rows.push({
    classes: [],
    cells: [{ column: "itemname", classes: ["level3", "mystery"], id: null, headers: null, lines: ["?"], itemName: null, typeLabel: null, iconTitle: null, link: null }],
  });
  const report = buildCourseGradeReport(value, OPTIONS);
  assert.equal(report.status, "partial");
  assert.equal(report.warnings.length, 2);
});

test("reports an unavailable gradebook instead of fabricating an empty one", () => {
  const report = buildCourseGradeReport(
    {
      path: "/course/view.php",
      title: "Course",
      tablePresent: false,
      headerColumns: [],
      rows: [],
      totalRowCount: 0,
      notices: ["The gradebook is not available to students in this course."],
    },
    OPTIONS,
  );
  assert.equal(report.status, "unavailable");
  assert.match(report.reason ?? "", /gradebook is not available/);
  assert.equal(report.courseTotal, null);
  assert.deepEqual(report.items, []);
});

test("reports a table with no visible items as empty", () => {
  const report = buildCourseGradeReport(
    { ...snapshot(), rows: snapshot().rows.filter((row) => row.cells.every((cell) => !cell.id?.startsWith("row_"))) },
    OPTIONS,
  );
  assert.equal(report.status, "empty");
  assert.match(report.reason ?? "", /no grade items/);
});

function clientWithCourses(ids: number[]) {
  const client = new BrowserMoodleClient({
    siteUrl: SITE,
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: true,
    idleTimeoutMs: 120_000,
  }) as any;
  const loaded: number[] = [];
  client.courses = async () => ids.map((id) => ({ id }));
  client.visibleActivities = async () => [];
  client.gradeReportSnapshot = async (courseId: number) => {
    loaded.push(courseId);
    return snapshot();
  };
  return { client: client as BrowserMoodleClient, loaded };
}

test("courseGrades reads only enrolled courses", async () => {
  const { client, loaded } = clientWithCourses([900001]);
  await assert.rejects(() => client.courseGrades(123), /not one of your enrolled Moodle courses/);
  assert.deepEqual(loaded, []);

  const report = await client.courseGrades(900001);
  assert.deepEqual(loaded, [900001]);
  assert.equal(report.courseId, 900001);
  assert.equal(report.status, "complete");
  await client.close();
});

const browserChannel = process.env.UCL_TEST_BROWSER_CHANNEL;

test(
  "in-page extractor reproduces the committed snapshot from the fixture HTML",
  { skip: browserChannel ? false : "set UCL_TEST_BROWSER_CHANNEL (e.g. msedge) to run the real-browser extractor check" },
  async () => {
    const { snapshotFromFixtureHtml } = await import("./grade-report-browser.js");
    const extracted = await snapshotFromFixtureHtml(FIXTURE_HTML, browserChannel!);
    assert.deepEqual(extracted, snapshot());
  },
);
