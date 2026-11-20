import assert from "node:assert/strict";
import test from "node:test";

import { BrowserMoodleClient, classifyBrowserResourceResponse } from "../src/moodle/browser-client.js";

function clientWithState(rawState: unknown, idleTimeoutMs = 120_000) {
  const client = new BrowserMoodleClient({
    siteUrl: "https://moodle.ucl.ac.uk",
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: false,
    idleTimeoutMs,
  }) as any;

  client.ajax = async (method: string) => {
    assert.equal(method, "core_courseformat_get_state");
    return typeof rawState === "string" ? rawState : JSON.stringify(rawState);
  };
  return client as BrowserMoodleClient;
}

test("courseContents maps UCL string IDs into ordered sections/modules", async () => {
  const client = clientWithState({
    course: { id: 10 },
    section: [
      {
        id: "100",
        section: 0,
        title: "General",
        cmlist: ["501", "502"],
        visible: true,
      },
      {
        id: "101",
        section: 1,
        title: "Week 1",
        cmlist: ["503"],
        visible: true,
      },
    ],
    cm: [
      {
        id: "503",
        name: "Slides",
        module: "resource",
        sectionid: "101",
        sectionnumber: 1,
        url: "https://moodle.ucl.ac.uk/mod/resource/view.php?id=503",
        visible: true,
      },
      {
        id: "501",
        name: "Forum",
        module: "forum",
        sectionid: "100",
        sectionnumber: 0,
        url: "https://moodle.ucl.ac.uk/mod/forum/view.php?id=501",
        visible: true,
      },
      {
        id: "502",
        name: "Page",
        module: "page",
        sectionid: "100",
        sectionnumber: 0,
        url: "https://moodle.ucl.ac.uk/mod/page/view.php?id=502",
        visible: true,
      },
    ],
  });

  const sections = await client.courseContents(10);
  assert.equal(sections.length, 2);
  assert.equal(sections[0]?.id, 100);
  assert.deepEqual(
    sections[0]?.modules?.map((module) => module.id),
    [501, 502],
  );
  assert.equal(sections[1]?.modules?.[0]?.modname, "resource");
  assert.equal(sections[1]?.name, "Week 1");
});

test("resources creates opaque selectable IDs from UCL string activity IDs", async () => {
  const client = clientWithState({
    course: { id: 10 },
    section: [
      {
        id: "101",
        section: 1,
        title: "Week 1",
        cmlist: ["501", "502", "503"],
        visible: true,
      },
    ],
    cm: [
      {
        id: "501",
        name: "Lecture.pdf",
        module: "resource",
        sectionid: "101",
        sectionnumber: 1,
        url: "https://moodle.ucl.ac.uk/mod/resource/view.php?id=501",
        visible: true,
      },
      {
        id: "502",
        name: "Reading page",
        module: "page",
        sectionid: "101",
        sectionnumber: 1,
        url: "https://moodle.ucl.ac.uk/mod/page/view.php?id=502",
        visible: true,
      },
      {
        id: "503",
        name: "External",
        module: "url",
        sectionid: "101",
        sectionnumber: 1,
        url: "https://moodle.ucl.ac.uk/mod/url/view.php?id=503",
        visible: true,
      },
    ],
  });

  const result = await client.resources(10);
  const section = result.sections[0]!;
  assert.equal(section.resources.length, 1);
  assert.equal(section.links.length, 3);
  assert.equal(section.resources[0]?.moduleId, 501);
  assert.equal(section.resources[0]?.resolvesOnFetch, true);
  assert.equal(typeof section.resources[0]?.fileId, "string");
});

test("idle browser close retains unexpired Moodle file capabilities", async () => {
  const client = clientWithState(
    {
      section: [
        {
          id: "101",
          section: 1,
          title: "Week 1",
          cmlist: ["501"],
          visible: true,
        },
      ],
      cm: [
        {
          id: "501",
          name: "Lecture.pdf",
          module: "resource",
          sectionid: "101",
          sectionnumber: 1,
          url: "https://moodle.ucl.ac.uk/mod/resource/view.php?id=501",
          visible: true,
        },
      ],
    },
    5,
  ) as any;

  const result = await client.resources(10);
  const fileId = result.sections[0]?.resources[0]?.fileId;
  assert.equal(typeof fileId, "string");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(client.fileRefs.has(fileId), true);
});

test("courseContents rejects malformed course-format state", async () => {
  const client = clientWithState("not json");
  await assert.rejects(() => client.courseContents(10), /invalid JSON/i);
});

test("resource response trust boundary allows HTTPS file redirects from Moodle", () => {
  const site = "https://moodle.ucl.ac.uk";

  assert.equal(
    classifyBrowserResourceResponse("https://moodle.ucl.ac.uk/pluginfile.php/1/file.pdf", "application/pdf", site),
    "file",
  );
  assert.equal(
    classifyBrowserResourceResponse("https://files.example-cdn.test/signed/file.pdf", "application/pdf", site),
    "file",
  );
  assert.equal(
    classifyBrowserResourceResponse("https://moodle.ucl.ac.uk/mod/resource/view.php?id=1", "text/html", site),
    "moodle-html",
  );
  assert.equal(
    classifyBrowserResourceResponse("https://files.example-cdn.test/interstitial", "text/html", site),
    "reject",
  );
  assert.equal(
    classifyBrowserResourceResponse("http://files.example-cdn.test/file.pdf", "application/pdf", site),
    "reject",
  );
  assert.equal(
    classifyBrowserResourceResponse("https://moodle.ucl.ac.uk/login/index.php", "text/html", site),
    "reject",
  );
});
