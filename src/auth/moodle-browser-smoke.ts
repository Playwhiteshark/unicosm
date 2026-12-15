import "../load-settings.js";

import { loadConfig } from "../config.js";
import { BrowserMoodleClient } from "../moodle/browser-client.js";

async function main(): Promise<void> {
  const config = loadConfig().moodle;
  const client = new BrowserMoodleClient({
    siteUrl: config.siteUrl,
    profileDirectory: config.browserProfile,
    channel: config.browserChannel,
    headless: config.browserHeadless,
  });

  try {
    const courses = await client.courses();

    let richest:
      | {
        courseId: number;
        sectionCount: number;
        moduleCount: number;
      }
      | undefined;
    let coursesWithActivities = 0;

    for (const course of courses) {
      if (typeof course.id !== "number") continue;
      const outline = await client.outline(course.id);
      const moduleCount = outline.sections.reduce(
        (sum, section) => sum + section.modules.length,
        0,
      );
      if (moduleCount > 0) coursesWithActivities += 1;

      if (!richest || moduleCount > richest.moduleCount) {
        richest = {
          courseId: course.id,
          sectionCount: outline.sections.length,
          moduleCount,
        };
      }
    }

    let sample: Record<string, unknown> | undefined;
    if (richest) {
      const resources = await client.resources(richest.courseId);
      sample = {
        sectionCount: richest.sectionCount,
        moduleCount: richest.moduleCount,
        fileCount: resources.sections.reduce(
          (sum, section) => sum + section.resources.length,
          0,
        ),
        activityLinkCount: resources.sections.reduce(
          (sum, section) => sum + section.links.length,
          0,
        ),
      };
    }

    console.log(JSON.stringify({
      transport: "browser-session",
      authenticated: true,
      browserMode: config.browserHeadless ? "headless" : "headed",
      siteName: "UCL Moodle",
      detectedCourseCount: courses.length,
      coursesProbed: courses.filter((course) => typeof course.id === "number").length,
      coursesWithActivities,
      ...(sample ? { sampleCourse: sample } : {}),
      note: "Sanitized smoke test: all enrolled course outlines are probed to select an activity-bearing sample, but no course names/IDs, session values, file URLs or document contents are printed, and no file is downloaded.",
    }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Moodle browser transport smoke test failed: ${message}`);
  process.exitCode = 1;
});
