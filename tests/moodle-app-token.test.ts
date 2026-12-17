import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { appLaunchUrl, isAppLaunchLink, parseLaunchValue, savedTokenFile, signatureMatches } from "../src/auth/moodle-app-token-parse.js";
import { enabledProviders, loadConfig } from "../src/config.js";
import { extractDownloadedToolResult } from "../src/documents/extract.js";
import { TokenMoodleClient } from "../src/moodle/token-client.js";
import { MoodleWsClient, MoodleWsError, WS_USER_AGENT } from "../src/moodle/ws-client.js";

const SITE = "https://moodle.example.ac.uk";
const TOKEN = "0123456789abcdef0123456789abcdef";
const now = Math.floor(Date.now() / 1000);

const FIXTURES: Record<string, unknown> = {
  core_webservice_get_site_info: { sitename: "Example &amp; Moodle", userid: 42, release: "4.5" },
  core_enrol_get_users_courses: [
    { id: 7, shortname: "ROB101", fullname: "Robotics &amp; AI", startdate: now - 86400, enddate: now + 86400 * 90 },
    { id: 8, shortname: "HID", fullname: "Hidden", hidden: true },
  ],
  core_course_get_contents: [
    {
      id: 70,
      name: "Week 1",
      section: 1,
      summary: "<p>Intro</p>",
      modules: [
        {
          id: 701, name: "Lecture 1 slides", modname: "resource", url: `${SITE}/mod/resource/view.php?id=701`,
          completion: 1, completiondata: { state: 1, hascompletion: true, istrackeduser: true },
          contents: [
            { type: "file", filename: "extra.png", sortorder: 0, fileurl: `${SITE}/webservice/pluginfile.php/1/mod_resource/content/1/extra.png?token=${TOKEN}` },
            { type: "file", filename: "L1.pdf", sortorder: 1, mimetype: "application/pdf", fileurl: `${SITE}/webservice/pluginfile.php/1/mod_resource/content/1/L1.pdf?forcedownload=1&token=${TOKEN}` },
          ],
        },
        {
          id: 702, name: "Lab 7 brief", modname: "assign", url: `${SITE}/mod/assign/view.php?id=702`,
          completion: 2, completiondata: { state: 0, hascompletion: true, istrackeduser: true },
          dates: [{ label: "Due:", timestamp: now + 3600 }],
        },
        { id: 703, name: "Readings", modname: "folder", url: `${SITE}/mod/folder/view.php?id=703`, completion: 0,
          contents: [{ type: "file", filename: "paper.pdf", filepath: "/week1/", fileurl: `${SITE}/webservice/pluginfile.php/2/mod_folder/content/0/week1/paper.pdf` }] },
        { id: 704, name: "Week 1 notesSee the notes and the quiz", modname: "label",
          description: `<h4>Week 1 notes</h4><p>See <a href="${SITE}/pluginfile.php/3/mod_label/intro/notes.pdf">the notes</a> and <a href="${SITE}/mod/quiz/view.php?id=705">the quiz</a></p>` },
        { id: 706, name: "Hidden thing", modname: "page", uservisible: false },
      ],
    },
  ],
  gradereport_user_get_grade_items: {
    usergrades: [{
      gradeitems: [
        { id: 1, itemname: "Lab 7", itemtype: "mod", itemmodule: "assign", cmid: 702, gradeformatted: "-", rangeformatted: "0&ndash;100", weightformatted: "50.00 %" },
        { id: 2, itemname: "Quiz 1", itemtype: "mod", itemmodule: "quiz", cmid: 705, gradeformatted: "8.00", graderaw: 8, percentageformatted: "80.00 %", feedback: "<p>Good</p>" },
        { id: 4, itemname: "", itemtype: "category", gradeformatted: "-" },
        { id: 3, itemname: null, itemtype: "course", gradeformatted: "40.00" },
      ],
    }],
  },
  mod_quiz_get_quizzes_by_courses: { quizzes: [{ id: 50, course: 7, coursemodule: 705, name: "Quiz 1", grade: 10, sumgrades: 20, attempts: 2, grademethod: 1 }] },
  mod_quiz_get_user_attempts: { attempts: [{ attempt: 1, state: "finished", timefinish: now - 100, sumgrades: 16 }] },
  mod_quiz_get_user_best_grade: { hasgrade: true, grade: 8 },
  mod_forum_get_forums_by_courses: [{ id: 90, cmid: 900, course: 7, name: "Announcements", type: "news" }],
  mod_forum_get_forum_discussions: {
    discussions: [
      { discussion: 1, name: "Deadline moved", message: `<p>Lab 7 is now due Friday. <a href="${SITE}/mod/assign/view.php?id=702">Lab 7</a></p>`, userfullname: "Dr Staff", created: now - 3600, numreplies: 0 },
      { discussion: 2, name: "Old news", message: "<p>old</p>", created: now - 86400 * 60 },
      { discussion: 3, name: "Pinned welcome", message: "<p>hi</p>", created: now - 86400 * 90, pinned: true },
    ],
  },
};

interface Seen { url: string; body: URLSearchParams; headers: Headers }

function fakeFetch(seen: Seen[] = [], overrides: Record<string, unknown> = {}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = new URLSearchParams(init?.body ? String(init.body) : "");
    seen.push({ url, body, headers: new Headers(init?.headers) });
    if (url.includes("/webservice/pluginfile.php/")) {
      return new Response("%PDF-1.4 fake", { headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="L1.pdf"' } });
    }
    const fn = body.get("wsfunction") ?? "";
    const value = fn in overrides ? overrides[fn] : FIXTURES[fn];
    return new Response(JSON.stringify(value ?? { exception: "x", errorcode: "nofixture", message: fn }));
  }) as typeof fetch;
}

function client(seen: Seen[] = [], overrides: Record<string, unknown> = {}): { ws: MoodleWsClient; moodle: TokenMoodleClient } {
  const ws = new MoodleWsClient({ siteUrl: SITE, token: TOKEN, fetch: fakeFetch(seen, overrides) });
  return { ws, moodle: new TokenMoodleClient(ws, { timeZone: "Europe/London" }) };
}

test("write functions are refused before any request leaves the machine", async () => {
  const seen: Seen[] = [];
  const { ws } = client(seen);
  for (const fn of ["mod_assign_save_submission", "core_message_send_instant_messages", "mod_forum_add_discussion_post", "core_user_update_users"]) {
    await assert.rejects(ws.call(fn), (e: MoodleWsError) => e.code === "not_allowed");
  }
  assert.equal(seen.length, 0);
});

test("requests carry the honest user agent and the token only in the body", async () => {
  const seen: Seen[] = [];
  await client(seen).moodle.courses();
  assert.equal(seen[0]!.headers.get("user-agent"), WS_USER_AGENT);
  assert.doesNotMatch(WS_USER_AGENT, /MoodleMobile|Mozilla|Chrome/);
  assert.equal(seen[0]!.body.get("wstoken"), TOKEN);
  assert.ok(!seen[0]!.url.includes(TOKEN));
});

test("courses hide hidden courses and decode names", async () => {
  const courses = await client().moodle.courses();
  assert.deepEqual(courses.map((c) => c.shortname), ["ROB101"]);
  assert.equal(courses[0]!.fullname, "Robotics & AI");
});

test("outline maps completion, dates and hides invisible modules", async () => {
  const outline = await client().moodle.outline(7);
  const modules = outline.sections[0]!.modules;
  assert.deepEqual(modules.map((m) => m.name), ["Lecture 1 slides", "Lab 7 brief", "Readings", "Week 1 notes"]);
  assert.equal(modules[0]!.completion?.state, "complete");
  assert.equal(modules[1]!.completion?.state, "incomplete");
  assert.equal(modules[2]!.completion?.state, "not-tracked");
  assert.ok(!("completion" in modules[3]!));
  assert.match(modules[1]!.dates![0]!, /^Due: \w+day/);
});

test("resources give opaque file IDs, never tokens, and cover resource, folder and label files", async () => {
  const { moodle } = client();
  const value = await moodle.resources(7);
  const text = JSON.stringify(value);
  assert.ok(!text.includes(TOKEN));
  assert.ok(!text.includes("pluginfile.php/1/"), "authenticated file URLs are not returned");
  const resources = value.sections[0]!.resources;
  assert.deepEqual(resources.map((r) => r.moduleType), ["resource", "folder-file", "label-file"]);
  assert.equal(resources[1]!.folderFilePath, "/week1/paper.pdf");
  assert.ok(value.sections[0]!.links.some((l) => l.type === "quiz" && String(l.url).endsWith("id=705")));

  const fetched = await moodle.fetchResource(String(resources[0]!.fileId));
  const doc = await extractDownloadedToolResult(fetched, "text").catch(() => undefined);
  assert.equal(fetched.content[1]!.resource.mimeType, "application/pdf");
  assert.ok(doc === undefined || doc.filename === "L1.pdf");
  await assert.rejects(moodle.fetchResource("not-a-file-id"), /Unknown or expired fileId/);
});

test("the main resource file is the one Moodle marks as main", async () => {
  const seen: Seen[] = [];
  const { moodle } = client(seen);
  const value = await moodle.resources(7);
  await moodle.fetchResource(String(value.sections[0]!.resources[0]!.fileId));
  const download = seen.find((s) => s.url.includes("pluginfile.php"))!;
  assert.match(download.url, /L1\.pdf/);
  assert.match(download.url, /token=/, "the token is only added for the actual download");
});

test("grades map Moodle's report: '-' is not-shown, never zero", async () => {
  const report = await client().moodle.courseGrades(7);
  assert.equal(report.status, "complete");
  assert.equal(report.source.transport, "app-token");
  const [lab, quiz] = report.items;
  assert.equal(lab!.grade?.state, "not-shown");
  assert.equal(lab!.weight?.percent, 50);
  assert.equal(lab!.range?.display, "0–100", "HTML entities in Moodle's formatted fields are decoded");
  assert.equal(report.items.find((i) => i.kind === "category-total")?.name, "Category total");
  assert.equal(quiz!.grade?.state, "graded");
  assert.equal(quiz!.grade?.value, 8);
  assert.equal(quiz!.feedback, "Good");
  assert.equal(report.courseTotal?.name, "Course total");
  assert.equal(report.coverage?.status, "all-in-report");
});

test("a course that hides grades reports unavailable instead of failing", async () => {
  const report = await client([], {
    gradereport_user_get_grade_items: { exception: "moodle_exception", errorcode: "nopermissiontoviewgrades", message: "Cannot view grades." },
  }).moodle.courseGrades(7);
  assert.equal(report.status, "unavailable");
});

test("quiz results use the app API and rescale attempt marks", async () => {
  const result = await client().moodle.quizResults(7);
  const quiz = result.quizzes[0]!;
  assert.equal(quiz.status, "graded");
  assert.equal(quiz.quizGrade?.display, "8/10");
  assert.equal(quiz.attempts[0]!.marks?.display, "16/20");
  assert.equal(quiz.attempts[0]!.grade?.value, 8);
  await assert.rejects(client().moodle.quizResults(7, [999]), /Not visible quiz activities/);
});

test("announcements keep recent and pinned posts and classify links", async () => {
  const value = await client().moodle.announcements(7, { sinceDays: 14, limit: 5 });
  assert.equal(value.status, "ok");
  if (value.status !== "ok") return;
  assert.deepEqual(value.announcements.map((a) => a.title).sort(), ["Deadline moved", "Pinned welcome"]);
  const moved = value.announcements.find((a) => a.title === "Deadline moved")!;
  assert.equal(moved.links[0]?.kind, "moodle-activity");
  assert.equal(moved.links[0]?.moduleId, 702);
  await assert.rejects(client().moodle.announcements(99, { sinceDays: 14, limit: 5 }), /not one of your enrolled/);
});

test("find_activity searches every course through the API", async () => {
  const result = await client().moodle.findActivity({ query: "lab 7", limit: 5 });
  assert.equal(result.results[0]!.name, "Lab 7 brief");
  assert.equal(result.searchedCourses, 1);
});

test("an expired token tells the user to sign in again", async () => {
  const { moodle } = client([], { core_webservice_get_site_info: { exception: "moodle_exception", errorcode: "invalidtoken", message: "Invalid token" } });
  await assert.rejects(moodle.courses(), (e: MoodleWsError) => e.code === "invalid_token" && /signin moodle/.test(e.message));
});

test("file downloads only accept this site's pluginfile URLs", () => {
  const { ws } = client();
  for (const bad of ["https://evil.example/pluginfile.php/1/a.pdf", `${SITE}/login/index.php`, `${SITE}.evil.example/pluginfile.php/1/a.pdf`]) {
    assert.throws(() => ws.tokenFileUrl(bad), (e: MoodleWsError) => e.code === "bad_file_url");
  }
});

test("the launch redirect is parsed and its signature checked", () => {
  const passport = "a1b2c3d4e5f60718";
  const signature = createHash("md5").update(SITE + passport).digest("hex");
  const parsed = parseLaunchValue(`moodlemobile://token=${Buffer.from(`${signature}:::${TOKEN}:::private`).toString("base64")}`);
  assert.ok("signature" in parsed);
  assert.equal(parsed.token, TOKEN);
  assert.ok(signatureMatches(parsed.signature, SITE, passport));
  assert.ok(!signatureMatches(parsed.signature, SITE, "different"));
});

test("app-launch links are recognised for any app scheme, never for web links", () => {
  const encoded = Buffer.from(`sig:::${TOKEN}`).toString("base64");
  for (const good of [
    `moodlemobile://token=${encoded}`,
    `examplemoodle://token=${encoded}`,
    `com.example.moodle://token=${encoded}`,
    `My-App+v2://token=${encoded}`,
    `  moodlemobile://token=${encoded}  `,
  ]) {
    assert.ok(isAppLaunchLink(good), good);
  }
  for (const bad of [
    `https://token=${encoded}`,
    `http://token=${encoded}`,
    `HTTPS://token=${encoded}`,
    `file://token=${encoded}`,
    `${SITE}/admin/tool/mobile/launch.php?token=${encoded}`,
    `moodlemobile://login?token=${encoded}`,
    `1app://token=${encoded}`,
    "moodlemobile:token=abc",
    "",
  ]) {
    assert.ok(!isAppLaunchLink(bad), bad);
  }
});

test("the launch URL always asks for the confirmation page with the app link", () => {
  const url = new URL(appLaunchUrl(`${SITE}/`, "0f1e2d3c4b5a6978"));
  assert.equal(`${url.origin}${url.pathname}`, `${SITE}/admin/tool/mobile/launch.php`);
  assert.equal(url.searchParams.get("service"), "moodle_mobile_app");
  assert.equal(url.searchParams.get("passport"), "0f1e2d3c4b5a6978");
  assert.equal(url.searchParams.get("urlscheme"), "moodlemobile");
  assert.equal(url.searchParams.get("confirmed"), "1");
  const custom = new URL(appLaunchUrl(SITE, "ab", `${SITE}/custom/launch.php`));
  assert.equal(custom.pathname, "/custom/launch.php");
  assert.equal(custom.searchParams.get("confirmed"), "1");
});

test("a branded app link (forcedurlscheme) parses and passes the signature check", () => {
  const passport = "0f1e2d3c4b5a6978";
  const signature = createHash("md5").update(SITE + passport).digest("hex");
  const link = `examplemoodle://token=${Buffer.from(`${signature}:::${TOKEN}`).toString("base64")}`;
  assert.ok(isAppLaunchLink(link));
  const parsed = parseLaunchValue(link);
  assert.ok("signature" in parsed);
  assert.equal(parsed.token, TOKEN);
  assert.ok(signatureMatches(parsed.signature, SITE, passport));
  assert.ok(!signatureMatches(parsed.signature, SITE, "ffffffffffffffff"));
});

test("the saved token file keeps the web-service token and never the private token", () => {
  const privateToken = "PRIVATEsecretVALUE0123456789";
  const parsed = parseLaunchValue(`moodlemobile://token=${Buffer.from(`sig:::${TOKEN}:::${privateToken}`).toString("base64")}`);
  assert.equal("privateToken" in parsed && parsed.privateToken, privateToken, "parsing may still see it");
  const saved = savedTokenFile(SITE, parsed.token, new Date("2026-01-02T03:04:05Z"));
  assert.deepEqual(saved, { version: 1, siteUrl: SITE, token: TOKEN, obtainedAt: "2026-01-02T03:04:05.000Z" });
  assert.ok(!JSON.stringify(saved).includes(privateToken));
});

test("optional modules are chosen with UNICOSM_PROVIDERS", () => {
  assert.equal(enabledProviders(undefined).size, 7);
  assert.deepEqual([...enabledProviders("moodle,readinglists")], ["readinglists"]);
  assert.equal(enabledProviders("none").size, 0);
  assert.throws(() => enabledProviders("moodle,panopto"), /unknown module/);
});

test("the token comes from the environment first, then the gitignored token file for the same site", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ucl-token-file-"));
  const file = path.join(dir, "token.json");
  const saved = { ...process.env };
  try {
    fs.writeFileSync(file, JSON.stringify({ version: 1, siteUrl: SITE, token: TOKEN, obtainedAt: "" }));
    delete process.env.UCL_MOODLE_TOKEN;
    delete process.env.MOODLE_TOKEN;
    process.env.UCL_MOODLE_URL = SITE;
    process.env.UCL_MOODLE_APP_TOKEN_FILE = file;
    assert.equal(loadConfig().moodle.token, TOKEN);
    assert.equal(loadConfig().moodle.tokenSource, "token-file");
    process.env.UCL_MOODLE_URL = "https://other.example";
    assert.equal(loadConfig().moodle.token, undefined, "a token for another site is ignored");
    process.env.UCL_MOODLE_TOKEN = "fedcba9876543210fedcba9876543210";
    assert.equal(loadConfig().moodle.tokenSource, "environment");
  } finally {
    for (const key of ["UCL_MOODLE_TOKEN", "MOODLE_TOKEN", "UCL_MOODLE_URL", "UCL_MOODLE_APP_TOKEN_FILE"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the hosted runtime turns the laptop instruction into a renewal hint", async () => {
  const { hostedErrorText } = await import("../src/hosted/runtime-server.js");
  const { MOODLE_APP_TOKEN_EXPIRED } = await import("../src/moodle/ws-client.js");
  const text = hostedErrorText(MOODLE_APP_TOKEN_EXPIRED);
  assert.doesNotMatch(text, /npm run/);
  assert.match(text, /owner renews it/);
});
