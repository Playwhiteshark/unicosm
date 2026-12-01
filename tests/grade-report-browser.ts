import fs from "node:fs";

import { chromium } from "playwright-core";

import { extractGradeReportSnapshot, GRADE_REPORT_MAX_ROWS, PAGE_FUNCTION_NAME_SHIM, type GradeReportPageSnapshot } from "../src/moodle/grades.js";
import { extractQuizPageSnapshot, QUIZ_MAX_ATTEMPTS_READ, type QuizPageSnapshot } from "../src/moodle/quiz.js";

export const FIXTURE_REPORT_URL = "https://moodle.ucl.ac.uk/grade/report/user/index.php?id=900001";
export const FIXTURE_QUIZ_URL = (moduleId: number) => `https://moodle.ucl.ac.uk/mod/quiz/view.php?id=${moduleId}`;

/**
 * Serve a fixture HTML file at a real Moodle URL (intercepted; no network) and
 * run a production in-page extractor on it in a real browser.
 */
export async function extractFromFixture<T, A>(
  htmlPath: string,
  channel: string,
  url: string,
  extractor: (arg: A) => T,
  arg: A,
): Promise<T> {
  const html = fs.readFileSync(htmlPath, "utf8");
  const browser = await chromium.launch({ channel, headless: true });
  try {
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      route.request().url() === url
        ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html })
        : route.abort(),
    );
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
    return (await page.evaluate(extractor as (arg: A) => T, arg)) as T;
  } finally {
    await browser.close();
  }
}

export function snapshotFromFixtureHtml(htmlPath: string, channel: string): Promise<GradeReportPageSnapshot> {
  return extractFromFixture(htmlPath, channel, FIXTURE_REPORT_URL, extractGradeReportSnapshot, GRADE_REPORT_MAX_ROWS);
}

export function quizSnapshotFromFixtureHtml(htmlPath: string, channel: string, moduleId: number): Promise<QuizPageSnapshot> {
  return extractFromFixture(htmlPath, channel, FIXTURE_QUIZ_URL(moduleId), extractQuizPageSnapshot, QUIZ_MAX_ATTEMPTS_READ);
}

// Regenerate a committed snapshot:
//   tsx tests/grade-report-browser.ts report <fixture.html> <out.json>
//   tsx tests/grade-report-browser.ts quiz <fixture.html> <out.json> <moduleId>
if (process.argv[1]?.endsWith("grade-report-browser.ts") && process.argv[3] && process.argv[4]) {
  const channel = process.env.UCL_TEST_BROWSER_CHANNEL ?? (process.platform === "win32" ? "msedge" : "chromium");
  const [kind, input, output, moduleId] = process.argv.slice(2) as [string, string, string, string | undefined];
  const job = kind === "quiz"
    ? quizSnapshotFromFixtureHtml(input, channel, Number(moduleId))
    : snapshotFromFixtureHtml(input, channel);
  job
    .then((snapshot) => fs.writeFileSync(output, `${JSON.stringify(snapshot, null, 2)}\n`))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
