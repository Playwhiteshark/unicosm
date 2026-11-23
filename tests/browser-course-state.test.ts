import assert from "node:assert/strict";
import test from "node:test";

import { extractDownloadedToolResult } from "../src/documents/extract.js";
import { BrowserMoodleClient, classifyBrowserResourceResponse } from "../src/moodle/browser-client.js";

function clientWithState(rawState: unknown, idleTimeoutMs = 120_000, renderedDetails = new Map()) {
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
  client.renderedModuleDetails = async () => renderedDetails;
  client.renderedSectionModuleDetails = async () => new Map();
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
        cmlist: ["501", "502", "503", "504", "505", "506", "507"],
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
      {
        id: "504",
        name: "Handbook",
        module: "book",
        sectionid: "101",
        sectionnumber: 1,
        url: "https://moodle.ucl.ac.uk/mod/book/view.php?id=504",
        visible: true,
      },
      {
        id: "505",
        name: "Assignment",
        module: "assign",
        sectionid: "101",
        sectionnumber: 1,
        url: "https://moodle.ucl.ac.uk/mod/assign/view.php?id=505",
        visible: true,
      },
      {
        id: "506",
        name: "Linked label",
        module: "label",
        sectionid: "101",
        sectionnumber: 1,
        visible: true,
      },
      {
        id: "507",
        name: "Panopto",
        module: "lti",
        sectionid: "101",
        sectionnumber: 1,
        url: "https://moodle.ucl.ac.uk/mod/lti/view.php?id=507",
        visible: true,
      },
    ],
  });

  const result = await client.resources(10);
  const section = result.sections[0]!;
  assert.equal(section.resources.length, 2);
  assert.equal(section.links.length, 6);
  assert.deepEqual(
    section.links.map((link) => link.type),
    ["resource", "page", "url", "book", "assign", "lti"],
  );
  assert.equal(section.resources[0]?.moduleId, 501);
  assert.equal(section.resources[0]?.resolvesOnFetch, true);
  assert.equal(typeof section.resources[0]?.fileId, "string");
  assert.equal(section.resources[1]?.moduleType, "page");
});

test("AJAX course state is enriched with rendered label text and links", async () => {
  const fullName = "Lab session 7 focuses on arrays, strings, testing, and a complete set of practical exercises";
  const rendered = new Map([
    [
      601,
      {
        id: 601,
        name: fullName,
        description: fullName,
        links: [
          { name: "Lab sheet", href: "https://moodle.ucl.ac.uk/pluginfile.php/1/mod_label/intro/lab.txt" },
          { name: "Lab environment", href: "https://moodle.ucl.ac.uk/mod/url/view.php?id=77" },
        ],
      },
    ],
  ]);
  const client = clientWithState(
    {
      course: { id: 10 },
      section: [{ id: "112", section: 12, title: "Week 7", cmlist: ["601"], visible: true }],
      cm: [{ id: "601", name: "Lab session 7 focuses on arrays, strings, testing...", module: "label", sectionid: "112", sectionnumber: 12, visible: true }],
    },
    120_000,
    rendered,
  );

  const outline = await client.outline(10);
  const label = outline.sections[0]?.modules[0];
  assert.equal(label?.name, fullName);
  assert.equal(label?.description, fullName);

  const listing = await client.resources(10);
  assert.equal(listing.sections[0]?.resources[0]?.moduleType, "label-file");
  assert.equal(listing.sections[0]?.links[0]?.type, "url");
});

test("rendered label details are fetched once and reused with repeated AJAX state", async () => {
  const rawState = {
    section: [{ id: "112", section: 12, title: "Week 7", cmlist: ["601"], visible: true }],
    cm: [{ id: "601", name: "Truncated label...", module: "label", sectionid: "112", sectionnumber: 12, visible: true }],
  };
  const client = new BrowserMoodleClient({
    siteUrl: "https://moodle.ucl.ac.uk",
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: false,
  }) as any;
  let navigations = 0;
  client.ajax = async () => JSON.stringify(rawState);
  client.ensureAuthenticated = async () => ({
    page: {
      title: async () => "Course",
      evaluate: async () => ({
        details: [{ id: 601, name: "Complete rendered label", description: "Complete rendered label", links: [] }],
        sections: [{ id: 112, number: 12 }],
      }),
    },
  });
  client.pacedGoto = async () => {
    navigations += 1;
  };

  await (client as BrowserMoodleClient).outline(10);
  await (client as BrowserMoodleClient).resources(10);
  assert.equal(navigations, 1);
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

type SyntheticActivity = {
  id: number;
  type: string;
  name: string;
  href?: string;
  html?: string;
  description?: string;
  links?: Array<{ name: string; href: string }>;
};

function courseIndexHtml(numbers: number[]): string {
  return `<html><head><title>Course</title></head><body><nav id="course-index"><ul>${numbers
    .map(
      (number) =>
        `<li data-number="${number}" data-sectionid="${1_000 + number}"><a href="https://moodle.ucl.ac.uk/course/view.php?id=10&amp;section=${number}">Week ${number}</a></li>`,
    )
    .join("")}</ul></nav></body></html>`;
}

function sectionHtml(number: number, activities: SyntheticActivity[]): string {
  return `<html><head><title>Section: Week ${number} | Course | UCL Moodle</title></head><body>
    <li class="section main" data-for="section" data-number="${number}" data-id="${1_000 + number}">
      <h3 class="sectionname" data-for="section_title">Week ${number}</h3>
      <ul>${activities
        .map(
          (activity) => `<li class="activity modtype_${activity.type}" data-for="cmitem" data-id="${activity.id}">
            ${activity.html ?? `<a href="${activity.href ?? `https://moodle.ucl.ac.uk/mod/${activity.type}/view.php?id=${activity.id}`}">
              <span class="instancename">${activity.name}</span></a>`}
          </li>`,
        )
        .join("")}</ul>
    </li></body></html>`;
}

function renderedPageSnapshotFromSyntheticHtml(html: string) {
  const sections = [...html.matchAll(/<(?:li|section)\b([^>]*(?:data-for=["']section["']|class=["'][^"']*\bsection\b[^"']*)[^>]*)>/gi)]
    .map((match) => {
      const tag = `<li ${match[1] ?? ""}>`;
      const rawId = htmlAttribute(tag, "data-id") ?? htmlAttribute(tag, "data-sectionid");
      const rawNumber = htmlAttribute(tag, "data-number");
      return {
        id: rawId && /^\d+$/.test(rawId) ? Number(rawId) : undefined,
        number: rawNumber && /^\d+$/.test(rawNumber) ? Number(rawNumber) : undefined,
      };
    });
  const details = [...html.matchAll(/<li\b([^>]*\bactivity\b[^>]*)>([\s\S]*?)<\/li>/gi)]
    .map((match) => {
      const tag = `<li ${match[1] ?? ""}>`;
      const body = match[2] ?? "";
      const classes = htmlAttribute(tag, "class") ?? "";
      const type = classes.match(/\bmodtype_([\w-]+)/)?.[1] ?? "";
      const description = type === "label"
        ? body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
        : "";
      const links = [...body.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
        .map((link) => ({
          href: (link[1] ?? "").replace(/&amp;/g, "&"),
          name: (link[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
        }));
      return {
        id: Number(htmlAttribute(tag, "data-id")),
        name: description || body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
        description,
        links,
      };
    });
  return { details, sections };
}

function htmlAttribute(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, "i"))?.[1];
}

function syntheticCoursePageClient(
  sectionNumbers: number[],
  sectionPages: Map<number, string | string[]>,
) {
  const client = new BrowserMoodleClient({
    siteUrl: "https://moodle.ucl.ac.uk",
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: false,
  }) as any;
  let html = courseIndexHtml(sectionNumbers);
  let baseNavigations = 0;
  const sectionNavigations = new Map<number, number>();

  const page = {
    evaluate: async (_callback: unknown, wanted?: number) => {
      if (wanted === undefined) {
        const found = new Map<number, number | undefined>();
        for (const tag of html.match(/<[^>]+>/g) ?? []) {
          const rawNumber = htmlAttribute(tag, "data-number");
          if (rawNumber && /^\d+$/.test(rawNumber)) {
            const number = Number(rawNumber);
            const rawId = htmlAttribute(tag, "data-sectionid") ?? htmlAttribute(tag, "data-id");
            found.set(number, rawId && /^\d+$/.test(rawId) ? Number(rawId) : undefined);
          }
          const href = htmlAttribute(tag, "href")?.replace(/&amp;/g, "&");
          if (href) {
            const section = new URL(href).searchParams.get("section");
            if (section && /^\d+$/.test(section) && !found.has(Number(section))) found.set(Number(section), undefined);
          }
        }
        return [...found].map(([number, id]) => ({ number, id }));
      }

      const sectionTag = (html.match(/<(?:li|section)\b[^>]*(?:data-for=["']section["']|class=["'][^"']*\bsection\b[^"']*)[^>]*>/i) ?? [])[0];
      if (!sectionTag) return null;
      const number = Number(htmlAttribute(sectionTag, "data-number"));
      if (!Number.isSafeInteger(number) || number !== wanted) return number >= 0 ? { id: 1_000 + number, number, title: `Week ${number}`, items: [] } : null;
      const title = html.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1]?.replace(/<[^>]+>/g, "").trim() ?? `Week ${number}`;
      const items: SyntheticActivity[] = [];
      for (const match of html.matchAll(/<li\b([^>]*\bactivity\b[^>]*)>([\s\S]*?)<\/li>/gi)) {
        const tag = `<li ${match[1] ?? ""}>`;
        const body = match[2] ?? "";
        const classes = htmlAttribute(tag, "class") ?? "";
        const type = classes.match(/\bmodtype_([\w-]+)/)?.[1] ?? "";
        const id = Number(htmlAttribute(tag, "data-id"));
        const href = type === "label" ? undefined : body.match(/href=["']([^"']+)["']/i)?.[1];
        const description = type === "label"
          ? body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
          : "";
        const links = [...body.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
          .map((link) => ({ href: link[1] ?? "", name: (link[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }));
        items.push({
          id,
          type,
          name: description || body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
          description,
          links,
          ...(href ? { href } : {}),
        });
      }
      return { id: 1_000 + number, number, title, items };
    },
    title: async () => html.match(/<title>(.*?)<\/title>/i)?.[1] ?? "",
    waitForFunction: async () => undefined,
    waitForLoadState: async () => undefined,
  };

  client.ajax = async () => {
    throw new Error("MOODLE_AJAX_NOT_JSON: synthetic Cloudflare response");
  };
  client.ensureAuthenticated = async () => ({ page });
  client.pacedGoto = async (_page: unknown, rawUrl: string) => {
    const url = new URL(rawUrl);
    const rawSection = url.searchParams.get("section");
    if (rawSection === null) {
      baseNavigations += 1;
      html = courseIndexHtml(sectionNumbers);
      return;
    }
    const number = Number(rawSection);
    const count = sectionNavigations.get(number) ?? 0;
    sectionNavigations.set(number, count + 1);
    const configured = sectionPages.get(number);
    if (Array.isArray(configured)) html = configured[Math.min(count, configured.length - 1)] ?? "";
    else if (configured) html = configured;
    else html = sectionHtml(0, [{ id: 1, type: "forum", name: "Redirected general forum" }]);
  };

  return { client: client as BrowserMoodleClient, internals: client, getBaseNavigations: () => baseNavigations };
}

test("AJAX enrichment fetches only missing one-section-per-page label sections", async () => {
  const generalHtml = sectionHtml(0, [{
    id: 600,
    type: "label",
    name: "General links",
    html: '<div class="activity-altcontent">General links</div>',
  }]);
  const weekHtml = sectionHtml(12, [{
    id: 612,
    type: "label",
    name: "Week 7 lab...",
    html: `<div class="activity-altcontent">Complete Week 7 lab instructions
      <a href="https://moodle.ucl.ac.uk/pluginfile.php/12/mod_label/intro/week-7.txt">Week 7 sheet</a>
    </div>`,
  }]);
  const state = {
    section: [
      { id: "1000", section: 0, title: "General", cmlist: ["600"], visible: true },
      { id: "1012", section: 12, title: "Week 7", cmlist: ["612"], visible: true },
    ],
    cm: [
      { id: "600", name: "General links", module: "label", sectionid: "1000", sectionnumber: 0, visible: true },
      { id: "612", name: "Week 7 lab...", module: "label", sectionid: "1012", sectionnumber: 12, visible: true },
    ],
  };
  const client = new BrowserMoodleClient({
    siteUrl: "https://moodle.ucl.ac.uk",
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: false,
  }) as any;
  let html = generalHtml;
  const navigations: string[] = [];
  const page = {
    title: async () => html.match(/<title>(.*?)<\/title>/i)?.[1] ?? "Course",
    evaluate: async () => renderedPageSnapshotFromSyntheticHtml(html),
  };
  client.ajax = async () => JSON.stringify(state);
  client.ensureAuthenticated = async () => ({ page });
  client.pacedGoto = async (_page: unknown, rawUrl: string) => {
    navigations.push(rawUrl);
    const url = new URL(rawUrl);
    html = url.pathname === "/course/section.php" && url.searchParams.get("id") === "1012"
      ? weekHtml
      : generalHtml;
  };

  const outline = await (client as BrowserMoodleClient).outline(10);
  assert.equal(outline.incomplete, undefined);
  assert.match(
    outline.sections.find((section) => section.number === 12)?.modules[0]?.description ?? "",
    /Complete Week 7 lab instructions/,
  );
  assert.equal(navigations.length, 2);
  assert.match(navigations[1] ?? "", /\/course\/section\.php\?id=1012$/);

  const listing = await (client as BrowserMoodleClient).resources(10);
  assert.equal(listing.incomplete, undefined);
  assert.equal(
    listing.sections.find((section) => section.number === 12)?.resources[0]?.displayName,
    "Week 7 sheet",
  );
  assert.equal(navigations.length, 2);
});

test("page fallback enumerates sparse course sections from synthetic course HTML", async () => {
  const numbers = [0, 1, 3, 5, 6, 7, 8, 9, 10, 11, 12];
  const pages = new Map(
    numbers.map((number) => [
      number,
      sectionHtml(number, [{ id: 2_000 + number, type: "page", name: `Lab ${number}` }]),
    ]),
  );
  const { client } = syntheticCoursePageClient(numbers, pages);

  const result = await client.outline(10);
  assert.deepEqual(result.sections.map((section) => section.number), numbers);
  assert.equal(result.incomplete, undefined);
});

test("a redirected duplicate section is absent rather than the end of page probing", async () => {
  const pages = new Map<number, string>([
    [0, sectionHtml(0, [{ id: 2_000, type: "forum", name: "General forum" }])],
    [1, sectionHtml(1, [{ id: 2_001, type: "page", name: "Week 1" }])],
    [2, sectionHtml(0, [{ id: 2_000, type: "forum", name: "Redirected general forum" }])],
    [3, sectionHtml(3, [{ id: 2_003, type: "book", name: "Week 3 lab" }])],
  ]);
  const { client } = syntheticCoursePageClient([0, 1, 3], pages);

  const result = await client.outline(10);
  assert.deepEqual(result.sections.map((section) => section.number), [0, 1, 3]);
  assert.equal(result.incomplete, undefined);
});

test("an unverifiable section is surfaced as incomplete and is not cached for ten minutes", async () => {
  const pages = new Map<number, string | string[]>([
    [0, sectionHtml(0, [{ id: 2_000, type: "forum", name: "General forum" }])],
    [1, ["<html><head><title>Just a moment...</title></head></html>", sectionHtml(1, [])]],
  ]);
  const { client, internals, getBaseNavigations } = syntheticCoursePageClient([0, 1], pages);

  const first = await client.outline(10);
  assert.deepEqual(first.incomplete?.missingSections, [1]);
  assert.match(first.incomplete?.reason ?? "", /empty|redirected|blocked/i);
  assert.equal(internals.pageStates.size, 0);

  const resources = await client.resources(10);
  assert.deepEqual(resources.incomplete?.missingSections, [1]);
  assert.equal(getBaseNavigations(), 2);
});

test("page fallback retains page, URL, book, assignment, label, and LTI activities", async () => {
  const activities: SyntheticActivity[] = [
    { id: 2_001, type: "page", name: "Lab instructions" },
    { id: 2_002, type: "url", name: "Lab environment" },
    { id: 2_003, type: "book", name: "Lab handbook" },
    { id: 2_004, type: "assign", name: "Lab assignment" },
    { id: 2_005, type: "label", name: "Lab links", href: "https://example.test/lab" },
    { id: 2_006, type: "lti", name: "Panopto recording" },
  ];
  const { client } = syntheticCoursePageClient([0], new Map([[0, sectionHtml(0, activities)]]));

  const outline = await client.outline(10);
  assert.deepEqual(outline.sections[0]?.modules.map((module) => module.type), activities.map((activity) => activity.type));

  const resources = await client.resources(10);
  assert.deepEqual(resources.sections[0]?.links.map((link) => link.type), [
    "page", "url", "book", "assign", "external", "lti",
  ]);
});

test("rendered label HTML supplies full text, downloadable files, and embedded links", async () => {
  const fullLabel = "Lab session 7 focuses on arrays, strings, testing, and the complete practical exercise instructions";
  const labelHtml = `<div class="activity-altcontent contentwithoutlink no-overflow">
    <p>${fullLabel}</p>
    <a href="https://moodle.ucl.ac.uk/pluginfile.php/123/mod_label/intro/lab-7.txt">Lab 7 sheet</a>
    <a href="https://moodle.ucl.ac.uk/pluginfile.php/123/mod_label/intro/lab-7.txt">Duplicate sheet link</a>
    <a href="https://moodle.ucl.ac.uk/mod/url/view.php?id=77">Lab environment</a>
    <a href="https://example.test/week-7">External guide</a>
  </div>`;
  const { client, internals } = syntheticCoursePageClient(
    [12],
    new Map([[12, sectionHtml(12, [{ id: 2_012, type: "label", name: "Lab session 7...", html: labelHtml }])]]),
  );

  const outline = await client.outline(10);
  const label = outline.sections.find((section) => section.number === 12)?.modules[0];
  assert.equal(label?.type, "label");
  assert.match(label?.description ?? "", /complete practical exercise instructions/);
  assert.ok((label?.name.length ?? 0) > 50);
  assert.doesNotMatch(label?.name ?? "", /\.\.\.$/);

  const listing = await client.resources(10);
  const section = listing.sections.find((candidate) => candidate.number === 12)!;
  assert.equal(section.resources.length, 1);
  assert.equal(section.resources[0]?.moduleType, "label-file");
  assert.equal(section.resources[0]?.displayName, "Lab 7 sheet");
  assert.deepEqual(section.links.map((link) => [link.type, link.name]), [
    ["url", "Lab environment"],
    ["external", "External guide"],
  ]);

  internals.fetchFileResponse = async () => ({
    status: 200,
    url: "https://moodle.ucl.ac.uk/pluginfile.php/123/mod_label/intro/lab-7.txt",
    headers: { "content-type": "text/plain", "content-disposition": "attachment; filename=lab-7.txt" },
    bytes: Buffer.from("Synthetic lab sheet"),
  });
  const downloaded = await client.fetchResource(section.resources[0]!.fileId as string);
  const extracted = await extractDownloadedToolResult(downloaded, "text");
  assert.equal(extracted.text, "Synthetic lab sheet");
});

test("page activities receive explicit file IDs and route through readable page text", async () => {
  const { client, internals } = syntheticCoursePageClient(
    [1],
    new Map([[1, sectionHtml(1, [{ id: 2_001, type: "page", name: "Lab instructions" }])]]),
  );
  const listing = await client.resources(10);
  const pageResource = listing.sections
    .find((section) => section.number === 1)
    ?.resources.find((resource) => resource.moduleType === "page");
  assert.equal(typeof pageResource?.fileId, "string");

  internals.resolvePageResponse = async () => ({
    status: 200,
    url: "https://moodle.ucl.ac.uk/mod/page/view.php?id=2001",
    headers: { "content-type": "text/plain", "content-disposition": "attachment; filename=lab-instructions.txt" },
    bytes: Buffer.from("Complete synthetic Page activity text"),
  });
  const downloaded = await client.fetchResource(pageResource!.fileId as string);
  const extracted = await extractDownloadedToolResult(downloaded, "markdown");
  assert.equal(extracted.text, "Complete synthetic Page activity text");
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
