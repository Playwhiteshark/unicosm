import fs from "node:fs";

import { chromium } from "playwright-core";

import { ACTIVITY_EXTRAS_SHIM, type RenderedActivityExtras } from "../src/moodle/activity-search.js";
import { extractDiscussionSnapshot, extractForumListSnapshot, FORUM_LIST_MAX_DISCUSSIONS, ANNOUNCEMENT_BODY_MAX_CHARS } from "../src/moodle/announcements.js";
import { PAGE_FUNCTION_NAME_SHIM } from "../src/moodle/grades.js";
import { extractFromFixture } from "./grade-report-browser.js";

export const FIXTURE_SECTION_URL = "https://moodle.ucl.ac.uk/course/view.php?id=900001&section=9";
export const FIXTURE_FORUM_URL = "https://moodle.ucl.ac.uk/mod/forum/view.php?id=900100";
export const FIXTURE_DISCUSSION_URL = "https://moodle.ucl.ac.uk/mod/forum/discuss.php?d=900042";

/** Run the production activity-extras extractor on every activity item of a fixture page. */
export async function activityExtrasFromFixtureHtml(
  htmlPath: string,
  channel: string,
): Promise<Record<string, RenderedActivityExtras>> {
  const html = fs.readFileSync(htmlPath, "utf8");
  const browser = await chromium.launch({ channel, headless: true });
  try {
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      route.request().url() === FIXTURE_SECTION_URL
        ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html })
        : route.abort(),
    );
    const page = await context.newPage();
    await page.goto(FIXTURE_SECTION_URL, { waitUntil: "domcontentloaded" });
    await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
    await page.evaluate(ACTIVITY_EXTRAS_SHIM);
    return await page.evaluate(() => {
      const extras = (globalThis as unknown as { __uclActivityExtras: (item: Element) => unknown }).__uclActivityExtras;
      const result: Record<string, unknown> = {};
      for (const item of Array.from(document.querySelectorAll('[data-for="cmitem"]'))) {
        result[item.getAttribute("data-id") ?? "?"] = extras(item);
      }
      return result;
    }) as Record<string, RenderedActivityExtras>;
  } finally {
    await browser.close();
  }
}

export function forumListFromFixtureHtml(htmlPath: string, channel: string) {
  return extractFromFixture(htmlPath, channel, FIXTURE_FORUM_URL, extractForumListSnapshot, FORUM_LIST_MAX_DISCUSSIONS);
}

export function discussionFromFixtureHtml(htmlPath: string, channel: string) {
  return extractFromFixture(htmlPath, channel, FIXTURE_DISCUSSION_URL, extractDiscussionSnapshot, ANNOUNCEMENT_BODY_MAX_CHARS);
}

// Regenerate committed snapshots:
//   tsx tests/activity-browser.ts activities|forum|discussion <fixture.html> <out.json>
if (process.argv[1]?.endsWith("activity-browser.ts") && process.argv[3] && process.argv[4]) {
  const channel = process.env.UCL_TEST_BROWSER_CHANNEL ?? (process.platform === "win32" ? "msedge" : "chromium");
  const [kind, input, output] = process.argv.slice(2) as [string, string, string];
  const job = kind === "activities"
    ? activityExtrasFromFixtureHtml(input, channel)
    : kind === "forum"
      ? forumListFromFixtureHtml(input, channel)
      : discussionFromFixtureHtml(input, channel);
  job
    .then((snapshot) => fs.writeFileSync(output, `${JSON.stringify(snapshot, null, 2)}\n`))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
