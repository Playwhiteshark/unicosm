import "dotenv/config";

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
    const status = await client.status();
    const courses = await client.courses();
    const first = courses[0];

    let sample: Record<string, unknown> | undefined;
    if (first?.id) {
      const outline = await client.outline(first.id);
      const resources = await client.resources(first.id);
      sample = {
        sectionCount: outline.sections.length,
        moduleCount: outline.sections.reduce((sum, section) => sum + section.modules.length, 0),
        fileCount: resources.sections.reduce((sum, section) => sum + section.resources.length, 0),
        activityLinkCount: resources.sections.reduce((sum, section) => sum + section.links.length, 0),
      };
    }

    console.log(JSON.stringify({
      transport: status.transport,
      authenticated: status.authenticated,
      siteName: status.siteName,
      moodleRelease: status.moodleRelease,
      detectedCourseCount: courses.length,
      ...(sample ? { sampleCourse: sample } : {}),
      note: "Sanitized smoke test: no course names/IDs, session values, file URLs or document contents are printed, and no file is downloaded.",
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
