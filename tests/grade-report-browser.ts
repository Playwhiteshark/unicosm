import fs from "node:fs";

import { chromium } from "playwright-core";

import { extractGradeReportSnapshot, GRADE_REPORT_MAX_ROWS, PAGE_FUNCTION_NAME_SHIM, type GradeReportPageSnapshot } from "../src/moodle/grades.js";

export const FIXTURE_REPORT_URL = "https://moodle.ucl.ac.uk/grade/report/user/index.php?id=900001";

/**
 * Serve a fixture HTML file at the real report URL (intercepted; no network)
 * and run the production in-page extractor on it in a real browser.
 */
export async function snapshotFromFixtureHtml(htmlPath: string, channel: string): Promise<GradeReportPageSnapshot> {
  const html = fs.readFileSync(htmlPath, "utf8");
  const browser = await chromium.launch({ channel, headless: true });
  try {
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      route.request().url() === FIXTURE_REPORT_URL
        ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html })
        : route.abort(),
    );
    const page = await context.newPage();
    await page.goto(FIXTURE_REPORT_URL, { waitUntil: "domcontentloaded" });
    await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
    return await page.evaluate(extractGradeReportSnapshot, GRADE_REPORT_MAX_ROWS);
  } finally {
    await browser.close();
  }
}

// `tsx tests/grade-report-browser.ts <fixture.html> <out.json>` regenerates a committed snapshot.
if (process.argv[1]?.endsWith("grade-report-browser.ts") && process.argv[2] && process.argv[3]) {
  const channel = process.env.UCL_TEST_BROWSER_CHANNEL ?? (process.platform === "win32" ? "msedge" : "chromium");
  snapshotFromFixtureHtml(process.argv[2], channel)
    .then((snapshot) => fs.writeFileSync(process.argv[3]!, `${JSON.stringify(snapshot, null, 2)}\n`))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
