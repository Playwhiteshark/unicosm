/**
 * Live check of the Moodle app token transport against the signed-in account.
 * Prints counts and names only, never the token or document text.
 *   npm run verify:moodle-app
 */
import "../load-settings.js";

import { loadConfig } from "../config.js";
import { extractDownloadedToolResult } from "../documents/extract.js";
import { TokenMoodleClient } from "../moodle/token-client.js";
import { MoodleWsClient } from "../moodle/ws-client.js";

const config = loadConfig();
if (!config.moodle.token) {
  console.error("No Moodle app token configured. Run `unicosm signin moodle` first.");
  process.exit(1);
}
const ws = new MoodleWsClient({ siteUrl: config.moodle.siteUrl, token: config.moodle.token });
const moodle = new TokenMoodleClient(ws, { timeZone: config.moodle.timeZone });
const rows: Array<[string, string]> = [];
async function check(name: string, fn: () => Promise<string>): Promise<void> {
  const started = Date.now();
  try {
    rows.push([name, `ok   ${await fn()} (${Date.now() - started} ms)`]);
  } catch (error) {
    rows.push([name, `FAIL ${(error as Error).message}`]);
  }
}

const courses = await moodle.courses();
await check("status", async () => {
  const s = await moodle.status();
  return `${s.siteName}, Moodle ${s.moodleRelease}, ${s.detectedCourseCount} courses (token from ${config.moodle.tokenSource})`;
});
let pdf: string | undefined;
await check("outline + resources (all courses)", async () => {
  let modules = 0;
  let files = 0;
  for (const course of courses) {
    modules += (await moodle.outline(course.id)).sections.reduce((n, s) => n + s.modules.length, 0);
    for (const section of (await moodle.resources(course.id)).sections) {
      files += section.resources.length;
      pdf ??= section.resources.find((r) => /lecture|slides|week/i.test(String(r.displayName)))?.fileId as string | undefined;
    }
  }
  return `${modules} activities, ${files} file IDs`;
});
await check("find_activity 'lab'", async () => `${(await moodle.findActivity({ query: "lab", limit: 20 })).resultCount} matches`);
let totals = { grades: 0, gradeCourses: 0, quizzes: 0, announcements: 0 };
await check("grades / quizzes / announcements (all courses)", async () => {
  for (const course of courses) {
    const grades = await moodle.courseGrades(course.id);
    if (grades.status !== "unavailable") {
      totals.gradeCourses++;
      totals.grades += grades.items.length;
    }
    totals.quizzes += (await moodle.quizResults(course.id)).quizzes.length;
    totals.announcements += (await moodle.announcements(course.id, { sinceDays: 120, limit: 10 })).announcements.length;
  }
  return `${totals.grades} grade rows in ${totals.gradeCourses}/${courses.length} courses, ${totals.quizzes} quizzes, ${totals.announcements} announcements (120 days)`;
});
await check("what changed in the last 30 days (current courses)", async () => {
  const changed = await moodle.changes({ sinceMs: Date.now() - 30 * 86_400_000, limit: 200 });
  return `${changed.changeCount} changes in ${changed.courses.length} of ${changed.checkedCourses} checked courses (${changed.endedCoursesNotChecked ?? 0} ended courses skipped)`;
});
if (pdf) {
  const fileId = pdf;
  await check("read one file", async () => {
    const doc = await extractDownloadedToolResult(await moodle.fetchResource(fileId), "markdown");
    return `${doc.mimeType}, ${doc.text.length} chars`;
  });
}
await check("write calls blocked", async () => {
  try {
    await ws.call("mod_assign_save_submission", {});
  } catch (error) {
    if (/allowlist/.test((error as Error).message)) return "refused before any request";
  }
  throw new Error("a write function was not refused");
});
const width = Math.max(...rows.map(([n]) => n.length));
for (const [name, line] of rows) console.log(`${name.padEnd(width)}  ${line}`);
process.exitCode = rows.some(([, line]) => line.startsWith("FAIL")) ? 1 : 0;
