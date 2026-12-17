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

// Eleven visible quizzes in course 7 (module IDs 801-811) plus one from another course that must be ignored.
const ELEVEN_QUIZZES = {
  quizzes: [
    ...Array.from({ length: 11 }, (_, index) => ({ id: 60 + index, course: 7, coursemodule: 801 + index, name: `Quiz ${index + 1}`, grade: 10, sumgrades: 10 })),
    { id: 99, course: 8, coursemodule: 899, name: "Other course quiz", grade: 10, sumgrades: 10 },
  ],
};

function wsFunctions(seen: Seen[]): string[] {
  return seen.map((s) => s.body.get("wsfunction") ?? "");
}

function quizIdsAsked(seen: Seen[], fn: string): number[] {
  return seen.filter((s) => s.body.get("wsfunction") === fn).map((s) => Number(s.body.get("quizid")));
}

test("quiz results read every visible quiz when no cap is set", async () => {
  const seen: Seen[] = [];
  const ws = new MoodleWsClient({ siteUrl: SITE, token: TOKEN, fetch: fakeFetch(seen, { mod_quiz_get_quizzes_by_courses: ELEVEN_QUIZZES }) });
  const result = await new TokenMoodleClient(ws, { timeZone: "Europe/London" }).quizResults(7);
  assert.equal(result.visibleQuizCount, 11);
  assert.deepEqual(result.quizzes.map((q) => q.moduleId), Array.from({ length: 11 }, (_, index) => 801 + index));
  assert.deepEqual(result.quizzes.map((q) => q.name), Array.from({ length: 11 }, (_, index) => `Quiz ${index + 1}`));
  assert.deepEqual(result.warnings, []);
  // site info + enrolled courses + quiz list, then two calls per quiz.
  assert.equal(seen.length, 3 + 2 * 11);
  assert.deepEqual(wsFunctions(seen).slice(0, 3), ["core_webservice_get_site_info", "core_enrol_get_users_courses", "mod_quiz_get_quizzes_by_courses"]);
  assert.deepEqual(quizIdsAsked(seen, "mod_quiz_get_user_attempts"), Array.from({ length: 11 }, (_, index) => 60 + index));
  assert.deepEqual(quizIdsAsked(seen, "mod_quiz_get_user_best_grade"), Array.from({ length: 11 }, (_, index) => 60 + index));
  assert.ok(!quizIdsAsked(seen, "mod_quiz_get_user_attempts").includes(99), "a quiz from another course is never read");
});

test("quiz results stop at maxQuizzesPerCall and say so", async () => {
  const seen: Seen[] = [];
  const ws = new MoodleWsClient({ siteUrl: SITE, token: TOKEN, fetch: fakeFetch(seen, { mod_quiz_get_quizzes_by_courses: ELEVEN_QUIZZES }) });
  const capped = new TokenMoodleClient(ws, { timeZone: "Europe/London", maxQuizzesPerCall: 10 });
  const result = await capped.quizResults(7);
  assert.equal(result.visibleQuizCount, 11);
  assert.deepEqual(result.quizzes.map((q) => q.moduleId), Array.from({ length: 10 }, (_, index) => 801 + index));
  assert.deepEqual(result.warnings, ["This course has 11 visible quizzes; only the first 10 were read. Pass quizIds to read others."]);
  assert.equal(seen.length, 3 + 2 * 10);
  assert.deepEqual(quizIdsAsked(seen, "mod_quiz_get_user_attempts"), Array.from({ length: 10 }, (_, index) => 60 + index));
  assert.ok(!quizIdsAsked(seen, "mod_quiz_get_user_best_grade").includes(70), "the eleventh quiz is not read");

  // Exactly at the cap: everything is read and there is no warning.
  const atCapSeen: Seen[] = [];
  const atCapWs = new MoodleWsClient({ siteUrl: SITE, token: TOKEN, fetch: fakeFetch(atCapSeen, { mod_quiz_get_quizzes_by_courses: ELEVEN_QUIZZES }) });
  const atCap = await new TokenMoodleClient(atCapWs, { maxQuizzesPerCall: 11 }).quizResults(7);
  assert.equal(atCap.quizzes.length, 11);
  assert.deepEqual(atCap.warnings, []);

  // quizIds pick exactly those quizzes, in the order asked, without duplicates, under the cap.
  const pickedSeen: Seen[] = [];
  const pickedWs = new MoodleWsClient({ siteUrl: SITE, token: TOKEN, fetch: fakeFetch(pickedSeen, { mod_quiz_get_quizzes_by_courses: ELEVEN_QUIZZES }) });
  const picked = await new TokenMoodleClient(pickedWs, { maxQuizzesPerCall: 10 }).quizResults(7, [811, 803, 811]);
  assert.deepEqual(picked.quizzes.map((q) => q.moduleId), [811, 803]);
  assert.deepEqual(picked.warnings, []);
  assert.deepEqual(quizIdsAsked(pickedSeen, "mod_quiz_get_user_attempts"), [70, 62]);
  assert.equal(pickedSeen.length, 3 + 2 * 2);
  await assert.rejects(new TokenMoodleClient(pickedWs).quizResults(7, [899]), /Not visible quiz activities in course 7: 899\./);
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
  assert.deepEqual([...enabledProviders(undefined)], ["recordings", "union", "readinglists", "library", "discovery", "timetable", "studyspaces"]);
  assert.deepEqual([...enabledProviders("all")], [...enabledProviders(undefined)]);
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

test("find_activity stops at maxCoursesPerSearch (the Worker's request budget) and names the rest", async () => {
  const courses = [7, 9, 10].map((id) => ({ id, shortname: `C${id}`, fullname: `Course ${id}`, startdate: now - 86400, enddate: now + 86400 * 90 }));
  const seen: Seen[] = [];
  const ws = new MoodleWsClient({ siteUrl: SITE, token: TOKEN, fetch: fakeFetch(seen, { core_enrol_get_users_courses: courses }) });
  const result = await new TokenMoodleClient(ws, { maxCoursesPerSearch: 2 }).findActivity({ query: "lab 7", limit: 5 });
  assert.equal(result.searchedCourses, 2);
  assert.equal(result.totalCourses, 3);
  assert.equal(result.incomplete?.notSearched?.length, 1, "the third course is named, not silently dropped");
  assert.equal(wsFunctions(seen).filter((fn) => fn === "core_course_get_contents").length, 2);

  const all = await new TokenMoodleClient(new MoodleWsClient({ siteUrl: SITE, token: TOKEN, fetch: fakeFetch([], { core_enrol_get_users_courses: courses }) }), { maxCoursesPerSearch: 3 })
    .findActivity({ query: "lab 7", limit: 5 });
  assert.equal(all.searchedCourses, 3);
  assert.equal("incomplete" in all, false, "exactly at the cap, nothing is left out");
});
