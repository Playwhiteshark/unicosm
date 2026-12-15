import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { BrowserMoodleClient } from "../src/moodle/browser-client.js";
import { buildCourseGradeReport, computeGradeCoverage, type GradeReportPageSnapshot } from "../src/moodle/grades.js";
import { parseQuizPage, parseScore, type QuizPageSnapshot } from "../src/moodle/quiz.js";

const SITE = "https://moodle.ucl.ac.uk";
const FIXTURES = path.join("tests", "fixtures");

function quizSnapshot(name: string): QuizPageSnapshot {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `moodle-quiz-view-${name}.snapshot.json`), "utf8")) as QuizPageSnapshot;
}

const identity = (moduleId: number) => ({ moduleId, name: "Synthetic quiz", url: `${SITE}/mod/quiz/view.php?id=${moduleId}` });

function blankQuizPage(moduleId: number, overrides: Partial<QuizPageSnapshot> = {}): QuizPageSnapshot {
  return {
    path: "/mod/quiz/view.php",
    moduleIdParam: String(moduleId),
    title: "Quiz",
    isQuizView: true,
    resultHeadings: [],
    overallFeedback: null,
    teacherComment: null,
    overridden: false,
    infoLines: [],
    attemptTable: null,
    attemptCards: [],
    notices: [],
    ...overrides,
  };
}

test("reads a pre-4.4 quiz page: final grade, attempt table and overall feedback", () => {
  const result = parseQuizPage(quizSnapshot("4.1-graded"), identity(900201));
  assert.equal(result.status, "graded");
  assert.deepEqual(result.quizGrade, {
    label: "Final grade",
    display: "13.50/15.00",
    value: 13.5,
    max: 15,
    percent: 90,
    gradingMethod: "Highest grade",
  });
  assert.equal(result.attempts.length, 1);
  assert.deepEqual(result.attempts[0], {
    number: 1,
    state: "finished",
    stateText: "Finished Submitted Monday, 3 November 2026, 10:12 AM",
    completed: "Monday, 3 November 2026, 10:12 AM",
    marks: { display: "13.50", value: 13.5, max: 15, percent: 90 },
    grade: { display: "13.50", value: 13.5, max: 15, percent: 90 },
    feedback: "Well done (synthetic)",
  });
  assert.equal(result.attemptsAllowed, "1");
  assert.equal(result.overallFeedback, "Well done (synthetic)");
});

test("reads 4.4+ attempt cards with several attempts, grade so far and pending manual grading", () => {
  const result = parseQuizPage(quizSnapshot("4.5-cards"), identity(900202));
  assert.equal(result.status, "graded");
  assert.equal(result.quizGrade?.label, "Highest grade so far");
  assert.equal(result.quizGrade?.value, 9);
  assert.equal(result.quizGrade?.max, 10);
  assert.deepEqual(
    result.attempts.map((attempt) => [attempt.number, attempt.state, attempt.grade?.value ?? null, attempt.awaitingGrading ?? false]),
    [
      [1, "finished", 7.5, false],
      [2, "finished", 9, false],
      [3, "finished", null, true],
    ],
  );
  assert.deepEqual(result.attempts[0]?.marks, { display: "6.00/8.00", value: 6, max: 8, percent: 75 });
  assert.equal(result.teacherComment, "Good progress (synthetic)");
});

test("a finished attempt whose grade is withheld is not-released, never zero", () => {
  const result = parseQuizPage(quizSnapshot("hidden"), identity(900203));
  assert.equal(result.status, "not-released");
  assert.equal(result.quizGrade, null);
  assert.equal(result.attempts[0]?.state, "finished");
  assert.equal(result.attempts[0]?.marks, undefined);
  assert.match(result.reason ?? "", /does not currently show you a grade/);
});

test("keeps a real zero as a grade", () => {
  const result = parseQuizPage(
    blankQuizPage(1, { resultHeadings: ["Your final grade for this quiz is 0.00/15.00."] }),
    identity(1),
  );
  assert.equal(result.status, "graded");
  assert.equal(result.quizGrade?.value, 0);
  assert.equal(result.quizGrade?.percent, 0);
});

test("distinguishes in-progress, no attempts and awaiting grading", () => {
  const inProgress = parseQuizPage(
    blankQuizPage(2, { attemptCards: [{ name: "Attempt 1", items: [{ title: "Status", content: "In progress" }] }] }),
    identity(2),
  );
  assert.equal(inProgress.status, "in-progress");

  const none = parseQuizPage(blankQuizPage(3, { infoLines: ["Attempts allowed: 1"] }), identity(3));
  assert.equal(none.status, "no-attempts");
  assert.equal(none.quizGrade, null);

  const pending = parseQuizPage(
    blankQuizPage(4, {
      attemptCards: [{ name: "Attempt 1", items: [{ title: "Status", content: "Finished" }, { title: "Grade", content: "Not yet graded" }] }],
    }),
    identity(4),
  );
  assert.equal(pending.status, "not-released");
  assert.match(pending.reason ?? "", /manual grading/);
});

test("a redirect away from the quiz is unavailable with Moodle's notice", () => {
  const result = parseQuizPage(
    blankQuizPage(5, { path: "/course/view.php", moduleIdParam: "900001", notices: ["This quiz is not currently available"] }),
    identity(5),
  );
  assert.equal(result.status, "unavailable");
  assert.match(result.reason ?? "", /not currently available/);
});

test("never returns attempt review links", () => {
  for (const name of ["4.1-graded", "4.5-cards", "hidden"]) {
    const text = JSON.stringify(parseQuizPage(quizSnapshot(name), identity(900201)));
    assert.equal(text.includes("review.php"), false);
    assert.equal(text.includes("attempt="), false);
  }
});

test("parses Moodle's score formats", () => {
  assert.deepEqual(parseScore("13.50/15.00"), { display: "13.50/15.00", value: 13.5, max: 15, percent: 90 });
  assert.deepEqual(parseScore("9.00 / 10.00"), { display: "9.00 / 10.00", value: 9, max: 10, percent: 90 });
  assert.deepEqual(parseScore("7.50 out of 10.00 (75%)"), { display: "7.50 out of 10.00 (75%)", value: 7.5, max: 10, percent: 75 });
  assert.deepEqual(parseScore("Not yet graded"), { display: "Not yet graded", value: null, max: null, percent: null });
});

// --- Grade report coverage ---------------------------------------------------

function gradeSnapshot(): GradeReportPageSnapshot {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, "moodle-grade-report-4.5.snapshot.json"), "utf8")) as GradeReportPageSnapshot;
}
const OPTIONS = { courseId: 900001, siteUrl: SITE, retrievedAt: "2026-11-30T12:00:00.000Z" };

test("coverage lists visible graded-type activities that have no report row", () => {
  const report = buildCourseGradeReport(gradeSnapshot(), OPTIONS);
  const coverage = computeGradeCoverage(report, [
    { moduleId: 5001, type: "assign", name: "Coursework 1" },
    { moduleId: 5002, type: "quiz", name: "Lab quiz" },
    { moduleId: 7001, type: "quiz", name: "Practical Exam 1" },
    { moduleId: 7002, type: "assign", name: "Coursework 5" },
    { moduleId: 8001, type: "page", name: "Reading" },
    { moduleId: 8002, type: "label", name: "Intro" },
  ]);
  assert.equal(coverage.status, "activities-missing-from-report");
  assert.equal(coverage.gradedTypeActivityCount, 4);
  assert.deepEqual(coverage.missingFromReport.map((activity) => activity.moduleId), [7001, 7002]);
  assert.match(coverage.note, /moodle_quiz_results/);
  assert.match(coverage.note, /not a zero/);

  const complete = computeGradeCoverage(report, [{ moduleId: 5001, type: "assign", name: "Coursework 1" }]);
  assert.equal(complete.status, "all-in-report");
  assert.deepEqual(complete.missingFromReport, []);
});

test("rows with data but no item-name cell produce a warning instead of vanishing", () => {
  const snapshot = gradeSnapshot();
  snapshot.rows.push({
    classes: ["cat_1"],
    cells: [{ column: "grade", classes: ["column-grade"], id: null, headers: null, lines: ["12.00"], itemName: null, typeLabel: null, iconTitle: null, link: null }],
  });
  const report = buildCourseGradeReport(snapshot, OPTIONS);
  assert.equal(report.status, "partial");
  assert.match(report.warnings.join(" "), /no grade item name cell/);
});

// --- Browser client ----------------------------------------------------------

function client(options: {
  courses?: number[];
  activities?: Array<{ moduleId: number; type: string; name: string }> | Error;
  quizPage?: (url: string) => QuizPageSnapshot | Error;
} = {}) {
  const instance = new BrowserMoodleClient({
    siteUrl: SITE,
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: true,
    idleTimeoutMs: 120_000,
  }) as any;
  const loaded: string[] = [];
  instance.courses = async () => (options.courses ?? [900001]).map((id) => ({ id }));
  instance.visibleActivities = async () => {
    if (options.activities instanceof Error) throw options.activities;
    return options.activities ?? [];
  };
  instance.gradeReportSnapshot = async () => gradeSnapshot();
  instance.quizPageSnapshot = async (url: string) => {
    loaded.push(url);
    const value = options.quizPage?.(url) ?? blankQuizPage(Number(new URL(url).searchParams.get("id")));
    if (value instanceof Error) throw value;
    return value;
  };
  return { client: instance as BrowserMoodleClient, loaded };
}

test("courseGrades attaches coverage, and degrades to unavailable coverage when the course state fails", async () => {
  const withActivities = client({ activities: [{ moduleId: 7001, type: "quiz", name: "Practical Exam 1" }] });
  const report = await withActivities.client.courseGrades(900001);
  assert.equal(report.status, "complete");
  assert.equal(report.coverage?.status, "activities-missing-from-report");
  await withActivities.client.close();

  const failing = client({ activities: new Error("state failed") });
  const degraded = await failing.client.courseGrades(900001);
  assert.equal(degraded.status, "complete");
  assert.equal(degraded.coverage?.status, "unavailable");
  await failing.client.close();
});

test("quizResults reads only visible quizzes of an enrolled course", async () => {
  const quizzes = [
    { moduleId: 7001, type: "quiz", name: "Practical Exam 1" },
    { moduleId: 7002, type: "quiz", name: "Practical Exam 2" },
    { moduleId: 5001, type: "assign", name: "Coursework 1" },
  ];
  const { client: instance, loaded } = client({
    activities: quizzes,
    quizPage: (url) => (url.endsWith("=7001") ? blankQuizPage(7001, { resultHeadings: ["Your final grade for this quiz is 12.00/15.00."] }) : blankQuizPage(7002)),
  });

  await assert.rejects(() => instance.quizResults(123), /not one of your enrolled/);
  await assert.rejects(() => instance.quizResults(900001, [5001]), /Not visible quiz activities in course 900001: 5001/);
  await assert.rejects(() => instance.quizResults(900001, [999]), /Not visible quiz activities/);
  assert.deepEqual(loaded, []);

  const all = await instance.quizResults(900001);
  assert.equal(all.visibleQuizCount, 2);
  assert.deepEqual(all.quizzes.map((quiz) => [quiz.moduleId, quiz.status]), [[7001, "graded"], [7002, "no-attempts"]]);
  assert.deepEqual(loaded, [`${SITE}/mod/quiz/view.php?id=7001`, `${SITE}/mod/quiz/view.php?id=7002`]);

  const one = await instance.quizResults(900001, [7002, 7002]);
  assert.deepEqual(one.quizzes.map((quiz) => quiz.moduleId), [7002]);
  await instance.close();
});

test("quizResults caps the number of pages per call and reports it", async () => {
  const many = Array.from({ length: 12 }, (_, index) => ({ moduleId: 100 + index, type: "quiz", name: `Quiz ${index}` }));
  const { client: instance, loaded } = client({ activities: many });
  const result = await instance.quizResults(900001);
  assert.equal(result.quizzes.length, 10);
  assert.equal(loaded.length, 10);
  assert.match(result.warnings.join(" "), /only the first 10/);
  await instance.close();
});

test("quizResults marks one broken quiz unavailable but propagates session failures", async () => {
  const activities = [
    { moduleId: 7001, type: "quiz", name: "A" },
    { moduleId: 7002, type: "quiz", name: "B" },
  ];
  const partial = client({
    activities,
    quizPage: (url) => (url.endsWith("=7001") ? new Error("page.goto: net::ERR_TIMED_OUT") : blankQuizPage(7002)),
  });
  const result = await partial.client.quizResults(900001);
  assert.deepEqual(result.quizzes.map((quiz) => quiz.status), ["unavailable", "no-attempts"]);
  await partial.client.close();

  const expired = client({
    activities,
    quizPage: () => new Error("UCL Moodle browser session is not usable or has expired. Run `study-connector signin recordings` locally to refresh it, then retry."),
  });
  await assert.rejects(() => expired.client.quizResults(900001), /has expired/);
  await expired.client.close();
});

const browserChannel = process.env.UCL_TEST_BROWSER_CHANNEL;

test(
  "in-page quiz extractor reproduces the committed snapshots from the fixture HTML",
  { skip: browserChannel ? false : "set UCL_TEST_BROWSER_CHANNEL (e.g. msedge) to run the real-browser extractor check" },
  async () => {
    const { quizSnapshotFromFixtureHtml } = await import("./grade-report-browser.js");
    for (const [name, id] of [["4.1-graded", 900201], ["4.5-cards", 900202], ["hidden", 900203]] as const) {
      const extracted = await quizSnapshotFromFixtureHtml(path.join(FIXTURES, `moodle-quiz-view-${name}.html`), browserChannel!, id);
      assert.deepEqual(extracted, quizSnapshot(name), name);
    }
  },
);
