import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { anchors, htmlToText, mainRegion, pageTitle } from "../relay-worker/src/builtin/html.js";
import { mintAccess, sameSecret, setupLink, verifyAccess } from "../relay-worker/src/builtin/links.js";
import { launchUrl, normaliseMoodleAddress, runMoodleTool, tokenFromLink, type MoodleContext } from "../relay-worker/src/builtin/moodle.js";

const SECRET = "fake-pairing-secret";

test("setup access values verify only for the same secret, account and lifetime", async () => {
  const value = await mintAccess(SECRET, "account-a", 60_000);
  assert.equal(await verifyAccess(SECRET, "account-a", value), true);
  assert.equal(await verifyAccess(SECRET, "account-b", value), false);
  assert.equal(await verifyAccess("another-secret", "account-a", value), false);
  // Tamper with a character well inside the signature: the last base64url character carries padding bits, so A and B can decode the same.
  const at = value.length - 6;
  assert.equal(await verifyAccess(SECRET, "account-a", value.slice(0, at) + (value[at] === "A" ? "B" : "A") + value.slice(at + 1)), false);
  assert.equal(await verifyAccess(SECRET, "account-a", await mintAccess(SECRET, "account-a", -1)), false);
  assert.equal(await verifyAccess(SECRET, "account-a", undefined), false);
});

test("setup links point at the Worker's own /setup page", async () => {
  const link = new URL(await setupLink("https://relay.example.workers.dev", SECRET, "account-a"));
  assert.equal(link.origin + link.pathname, "https://relay.example.workers.dev/setup");
  assert.equal(await verifyAccess(SECRET, "account-a", link.searchParams.get("k")), true);
  assert.equal(sameSecret("abc", "abc"), true);
  assert.equal(sameSecret("abc", "abd"), false);
});

test("Moodle addresses are normalised from whatever the student pastes", () => {
  assert.equal(normaliseMoodleAddress("moodle.example.ac.uk"), "https://moodle.example.ac.uk");
  assert.equal(normaliseMoodleAddress("http://intranet.example.net/login/index.php"), "https://intranet.example.net");
  assert.equal(normaliseMoodleAddress("https://vle.example.edu/moodle/my/"), "https://vle.example.edu/moodle");
  assert.equal(normaliseMoodleAddress("https://campus.example.org/course/view.php"), "https://campus.example.org");
});

test("the launch URL always asks for the confirmation page", () => {
  const url = new URL(launchUrl(undefined, "https://moodle.example.ac.uk", "12345"));
  assert.equal(url.pathname, "/admin/tool/mobile/launch.php");
  assert.equal(url.searchParams.get("passport"), "12345");
  assert.equal(url.searchParams.get("confirmed"), "1");
  const custom = new URL(launchUrl({ launchurl: "https://moodle.example.ac.uk/custom/launch.php" } as never, "https://moodle.example.ac.uk", "1"));
  assert.equal(custom.pathname, "/custom/launch.php");
});

test("tokens come from any app scheme, including a university's branded app", () => {
  const wwwroot = "https://intranet.example.net";
  const passport = "424242";
  const token = "0123456789abcdef0123456789abcdef";
  const signature = createHash("md5").update(wwwroot + passport).digest("hex");
  const value = Buffer.from(`${signature}:::${token}`).toString("base64");
  const pending = { siteUrl: wwwroot, wwwroot, passport, expiresAt: Date.now() + 60_000 };
  assert.equal(tokenFromLink(pending, `moodlemobile://token=${value}`), token);
  assert.equal(tokenFromLink(pending, `net.example.intranet.moodlemobile://token=${value}`), token);
  assert.throws(() => tokenFromLink({ ...pending, passport: "1" }, `moodlemobile://token=${value}`), /different sign-in/);
  assert.throws(() => tokenFromLink(pending, `https://intranet.example.net/admin/tool/mobile/launch.php?token=${value}`), /web address/);
});

test("HTML helpers keep links and readable text", () => {
  const html = `<html><head><title>My account &amp; more</title><style>p{}</style></head><body>
    <nav><a href="/x">Menu</a></nav><main><h1>Bookings</h1><p>Two&nbsp;tickets<br>for Friday</p>
    <a href="/account/tickets">Tickets</a><script>ignored()</script></main></body></html>`;
  assert.equal(pageTitle(html), "My account & more");
  const text = htmlToText(mainRegion(html));
  assert.match(text, /Bookings/);
  assert.match(text, /Two tickets/);
  assert.doesNotMatch(text, /ignored|Menu/);
  assert.deepEqual(anchors(mainRegion(html), "https://union.example.org/"), [{ href: "https://union.example.org/account/tickets", text: "Tickets" }]);
});

test("the Worker reads at most ten quizzes per call and says so", async () => {
  const site = "https://moodle.example.ac.uk";
  const quizzes = Array.from({ length: 11 }, (_, index) => ({ id: 60 + index, course: 7, coursemodule: 801 + index, name: `Quiz ${index + 1}`, grade: 10, sumgrades: 10 }));
  const answers: Record<string, unknown> = {
    core_webservice_get_site_info: { sitename: "Example", userid: 42 },
    core_enrol_get_users_courses: [{ id: 7, shortname: "C7", fullname: "Course 7" }],
    mod_quiz_get_quizzes_by_courses: { quizzes },
    mod_quiz_get_user_attempts: { attempts: [] },
    mod_quiz_get_user_best_grade: { hasgrade: false },
  };
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const fn = new URLSearchParams(String(init?.body ?? "")).get("wsfunction") ?? "";
    asked.push(fn);
    return new Response(JSON.stringify(answers[fn] ?? { exception: "x", errorcode: "nofixture", message: fn }));
  }) as typeof fetch;
  try {
    const ctx = {
      profile: { id: "example", name: "Example", moodleUrl: site, modules: [], timeZone: "Europe/London" },
      state: { moodle: { siteUrl: site, token: "0123456789abcdef0123456789abcdef", siteName: "Example", userId: 42, obtainedAt: "2030-01-01T00:00:00.000Z", lastCheckedAt: "2030-01-01T00:00:00.000Z" } },
      vault: {},
      signinHint: async () => "Sign in again.",
    } as unknown as MoodleContext;
    const result = await runMoodleTool(ctx, "moodle_quiz_results", { courseId: 7 });
    assert.ok(result.ok, result.ok ? "" : result.error);
    if (!result.ok) return;
    const value = JSON.parse(result.text) as { visibleQuizCount: number; quizzes: Array<{ moduleId: number }>; warnings: string[] };
    assert.equal(value.visibleQuizCount, 11);
    assert.deepEqual(value.quizzes.map((quiz) => quiz.moduleId), Array.from({ length: 10 }, (_, index) => 801 + index));
    assert.deepEqual(value.warnings, ["This course has 11 visible quizzes; only the first 10 were read. Pass quizIds to read others."]);
    assert.equal(asked.length, 3 + 2 * 10, "within the Workers Free outside-request budget");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("moodle_changes in the Worker: a bad date says what to fix, Moodle's own errors are marked, and 30 courses stay under 50 requests", async () => {
  const site = "https://moodle.example.ac.uk";
  const courses = Array.from({ length: 30 }, (_, index) => ({ id: 100 + index, shortname: `C${index}`, fullname: `Course ${index}` }));
  let failChecks = false;
  let fetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    fetches += 1;
    const fn = new URLSearchParams(String(init?.body ?? "")).get("wsfunction") ?? "";
    const answer: Record<string, unknown> = {
      core_webservice_get_site_info: { sitename: "Example", userid: 42 },
      core_enrol_get_users_courses: courses,
      core_course_get_contents: [{ id: 1, section: 1, name: "Week 1", modules: [{ id: 5, modname: "page", name: "Notes", url: `${site}/mod/page/view.php?id=5` }] }],
      core_course_check_updates: failChecks ? { exception: "moodle_exception", errorcode: "invalidrecord", message: "Can't find data record in database." } : { instances: [], warnings: [] },
    };
    return new Response(JSON.stringify(answer[fn] ?? { exception: "x", errorcode: "nofixture", message: fn }));
  }) as typeof fetch;
  try {
    const ctx = {
      profile: { id: "example", name: "Example", moodleUrl: site, modules: [], timeZone: "Europe/London" },
      state: { moodle: { siteUrl: site, token: "0123456789abcdef0123456789abcdef", siteName: "Example", userId: 42, obtainedAt: "2030-01-01T00:00:00.000Z", lastCheckedAt: "2030-01-01T00:00:00.000Z" } },
      vault: {},
      signinHint: async () => "Sign in again.",
    } as unknown as MoodleContext;

    const badDate = await runMoodleTool(ctx, "moodle_changes", { since: "10/12/2026" });
    assert.equal(badDate.ok, false);
    if (!badDate.ok) assert.match(badDate.error, /^since must be a date like 2026-12-10 \(the start of that day, Europe\/London\)/);

    fetches = 0;
    const all = await runMoodleTool(ctx, "moodle_changes", { sinceDays: 7 });
    assert.ok(all.ok, all.ok ? "" : all.error);
    if (!all.ok) return;
    const value = JSON.parse(all.text) as { checkedCourses: number; incomplete?: { notChecked?: unknown[] } };
    assert.ok(fetches <= 50, `${fetches} outside requests`);
    assert.equal(value.checkedCourses + (value.incomplete?.notChecked?.length ?? 0), 30, "every course is either checked or named as not checked");
    assert.ok((value.incomplete?.notChecked?.length ?? 0) > 0);

    failChecks = true;
    const refused = await runMoodleTool(ctx, "moodle_changes", { sinceDays: 7 });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.error, /^Moodle refused the update check in every course tried \(2\): Can't find data record/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
