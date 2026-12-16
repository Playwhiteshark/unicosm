import assert from "node:assert/strict";
import { test } from "node:test";

import { forwardToCloudRuntime, cloudRuntimeConfigured } from "../relay-worker/src/cloud-runtime.js";
import { providerCookieHosts, signinHostAllowed } from "../src/hosted/browser-auth.js";
import { parseSigninInput } from "../src/hosted/remote-signin.js";
import { authProviderForError, bearerMatches, hostedChildEnvironment, hostedErrorText } from "../src/hosted/runtime-server.js";
import { mintSigninToken, signinKey, signinLink, verifySigninToken } from "../src/hosted/signin-token.js";
import { mergeHostedState, parseHostedState, replaceHostCookies, type StoredCookie } from "../src/hosted/state-store.js";

const cookie = (name: string, domain: string, value = "v", expires = -1): StoredCookie => ({
  name, value, domain, path: "/", expires, httpOnly: true, secure: true, sameSite: "Lax",
});

test("sign-in tokens verify, expire and reject tampering or other keys", () => {
  const key = signinKey("x".repeat(40));
  const token = mintSigninToken(key, "moodle", 1_000, 60_000);
  assert.equal(verifySigninToken(key, token, 2_000)?.provider, "moodle");
  assert.equal(verifySigninToken(key, token, 61_001), null);
  assert.equal(verifySigninToken(signinKey("y".repeat(40)), token, 2_000), null);
  const [payload, signature] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ p: "union", e: 99_999_999, n: "a" })).toString("base64url");
  assert.equal(verifySigninToken(key, `${forged}.${signature}`, 2_000), null);
  assert.equal(verifySigninToken(key, `${payload}`, 2_000), null);
});

test("sign-in link keeps the token in the fragment, never the query", () => {
  const link = new URL(signinLink("https://relay.example", "abc.def"));
  assert.equal(link.pathname, "/signin");
  assert.equal(link.search, "");
  assert.equal(link.hash, "#t=abc.def");
});

test("hosted state merge drops expired cookies and keeps the newest value", () => {
  const merged = mergeHostedState(
    { cookies: [cookie("A", ".ucl.ac.uk", "old"), cookie("Gone", "x.org", "v", 10)], origins: [] },
    { cookies: [cookie("A", "ucl.ac.uk", "new")], origins: [] },
    100,
  );
  assert.deepEqual(merged.cookies.map((c) => `${c.name}=${c.value}`), ["A=new"]);
});

test("provider refresh replaces only that provider's cookies and keeps shared SSO cookies", () => {
  const sites = { moodle: "https://moodle.ucl.ac.uk", union: "https://studentsunionucl.org" };
  const base = {
    cookies: [
      cookie("MoodleSessionmipmdl", "moodle.ucl.ac.uk", "stale"),
      cookie("MoodleOld", "moodle.ucl.ac.uk"),
      cookie("SSESS1", ".studentsunionucl.org", "union"),
      cookie("ESTSAUTHPERSISTENT", ".login.microsoftonline.com", "old-sso"),
    ],
    origins: [],
  };
  const fresh = {
    cookies: [
      cookie("MoodleSessionmipmdl", "moodle.ucl.ac.uk", "fresh"),
      cookie("ESTSAUTHPERSISTENT", ".login.microsoftonline.com", "new-sso"),
    ],
    origins: [],
  };
  const next = replaceHostCookies(base, fresh, providerCookieHosts("moodle", sites));
  const values = Object.fromEntries(next.cookies.map((c) => [c.name, c.value]));
  assert.equal(values.MoodleSessionmipmdl, "fresh");
  assert.equal(values.MoodleOld, undefined);
  assert.equal(values.SSESS1, "union");
  assert.equal(values.ESTSAUTHPERSISTENT, "new-sso");
});

test("hosted state parser rejects malformed input", () => {
  assert.throws(() => parseHostedState("{}"));
  assert.throws(() => parseHostedState(JSON.stringify({ cookies: [{ name: 1 }], origins: [] })));
  assert.equal(parseHostedState(JSON.stringify({ cookies: [], origins: [] })).cookies.length, 0);
});

test("auth-required errors map to the right provider and drop laptop-only advice", () => {
  const moodle = "UCL Moodle browser session is not authenticated. Run `unicosm signin recordings` locally, complete UCL SSO, then retry.";
  assert.equal(authProviderForError("moodle_courses", moodle), "moodle");
  assert.equal(authProviderForError("union_status", moodle), null);
  assert.equal(
    authProviderForError("union_status", "Students' Union browser session is no longer authenticated. Run `unicosm signin union` locally and sign in again."),
    "union",
  );
  assert.equal(authProviderForError("moodle_courses", "Unknown or expired fileId."), null);
  assert.equal(hostedErrorText(moodle), "UCL Moodle browser session is not authenticated.");
});

test("bearer comparison is exact", () => {
  assert.equal(bearerMatches("Bearer secret-value", "secret-value"), true);
  assert.equal(bearerMatches("Bearer secret-valuE", "secret-value"), false);
  assert.equal(bearerMatches("secret-value", "secret-value"), false);
  assert.equal(bearerMatches(undefined, "secret-value"), false);
});

test("sign-in browser only loads UCL, Union and Microsoft sign-in hosts", () => {
  assert.equal(signinHostAllowed("https://moodle.ucl.ac.uk/my/"), true);
  assert.equal(signinHostAllowed("https://login.microsoftonline.com/common/oauth2"), true);
  assert.equal(signinHostAllowed("https://aadcdn.msftauth.net/x.js"), true);
  assert.equal(signinHostAllowed("https://studentsunionucl.org/user/login"), true);
  assert.equal(signinHostAllowed("https://evil.example/ucl.ac.uk"), false);
  assert.equal(signinHostAllowed("https://ucl.ac.uk.evil.example/"), false);
  assert.equal(signinHostAllowed("http://moodle.ucl.ac.uk/"), false);
});

test("sign-in input parser accepts only bounded, known actions", () => {
  assert.deepEqual(parseSigninInput({ type: "click", x: 10, y: 20 }), { type: "click", x: 10, y: 20 });
  assert.equal(parseSigninInput({ type: "click", x: -1, y: 20 }), null);
  assert.equal(parseSigninInput({ type: "click", x: 5000, y: 20 }), null);
  assert.equal(parseSigninInput({ type: "key", key: "Enter" })?.type, "key");
  assert.equal(parseSigninInput({ type: "key", key: "Control+A" }), null);
  assert.equal(parseSigninInput({ type: "text", text: "x".repeat(513) }), null);
  assert.equal(parseSigninInput({ type: "navigate", url: "https://evil.example" }), null);
});

test("relay forwards to the cloud runtime and maps failures", async () => {
  const env = { RUNTIME_URL: "https://runtime.example", RUNTIME_TOKEN: "t".repeat(40) };
  assert.equal(cloudRuntimeConfigured(env), true);
  assert.equal(cloudRuntimeConfigured({ RUNTIME_URL: "http://runtime.example", RUNTIME_TOKEN: "t".repeat(40) }), false);
  assert.equal(cloudRuntimeConfigured({}), false);

  const call = { type: "tool_call" as const, requestId: "r".repeat(20), tool: "moodle_courses", arguments: {}, deadlineMs: 1_000 };
  let seen: { url: string; auth: string | null; body: string } | undefined;
  const ok = await forwardToCloudRuntime(env, call, (async (url: string, init: RequestInit) => {
    seen = { url, auth: new Headers(init.headers).get("Authorization"), body: String(init.body) };
    return Response.json({ ok: true, content: "courses" });
  }) as typeof fetch);
  assert.deepEqual(ok, { type: "tool_result", requestId: call.requestId, ok: true, content: "courses" });
  assert.equal(seen?.url, "https://runtime.example/call");
  assert.equal(seen?.auth, `Bearer ${env.RUNTIME_TOKEN}`);
  assert.deepEqual(JSON.parse(seen?.body ?? "{}"), { tool: "moodle_courses", arguments: {} });

  const failed = await forwardToCloudRuntime(env, call, (async () => Response.json({ ok: false, error: "sign in" })) as typeof fetch);
  assert.equal(failed.ok, false);
  const unreachable = await forwardToCloudRuntime(env, call, (async () => { throw new TypeError("network"); }) as typeof fetch);
  assert.equal(unreachable.ok, false);
});

test("hosted child environment keeps container settings but not the runtime secret", () => {
  const env = hostedChildEnvironment({ DISPLAY: ":99", UCL_MOODLE_BROWSER_PROFILE: "/data/p", UCL_RUNTIME_TOKEN: "secret", PATH: "/bin" });
  assert.equal(env.DISPLAY, ":99");
  assert.equal(env.UCL_MOODLE_BROWSER_PROFILE, "/data/p");
  assert.equal(env.UCL_RUNTIME_TOKEN, undefined);
});

test("Moodle resource page candidates prefer the resource file over embedded images", async () => {
  const { pluginfileCandidates } = await import("../src/moodle/browser-client.js");
  const html = `<img src="https://moodle.ucl.ac.uk/pluginfile.php/1/theme_boost/logo/x/logo.png">
    <img src="https://moodle.ucl.ac.uk/pluginfile.php/2/course/overviewfiles/cover.jpg">
    <a href="https://moodle.ucl.ac.uk/pluginfile.php/3/mod_resource/content/1/Lecture05.pdf">Lecture</a>`;
  const ordered = pluginfileCandidates(html, new URL("https://moodle.ucl.ac.uk/mod/resource/view.php?id=1"));
  assert.match(ordered[0] ?? "", /mod_resource\/content\/1\/Lecture05\.pdf$/);
  assert.match(ordered[ordered.length - 1] ?? "", /\.(png|jpg)$/);
});

test("forced-download Moodle files get a MIME type from their filename", async () => {
  const { mimeForDownloadName } = await import("../src/moodle/browser-client.js");
  assert.equal(mimeForDownloadName("Lecture 05.PPTX"), "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  assert.equal(mimeForDownloadName("notes.pdf"), "application/pdf");
  assert.equal(mimeForDownloadName("mystery.bin"), "application/octet-stream");
});

test("Moodle folder pages yield only same-host mod_folder files, de-duplicated", async () => {
  const { folderFilesFromLinks } = await import("../src/moodle/browser-client.js");
  const files = folderFilesFromLinks([
    { href: "https://moodle.ucl.ac.uk/pluginfile.php/9/mod_folder/content/0/Test%202%20Problems.pdf?forcedownload=1", text: "Test 2 Problems.pdf" },
    { href: "https://moodle.ucl.ac.uk/pluginfile.php/9/mod_folder/content/0/Test%202%20Problems.pdf", text: "" },
    { href: "https://moodle.ucl.ac.uk/pluginfile.php/9/mod_folder/content/0/sol/Solutions.pdf?token=abc", text: "Solutions.pdf" },
    { href: "https://moodle.ucl.ac.uk/pluginfile.php/1/theme_boost/logo/x/logo.png", text: "" },
    { href: "https://evil.example/pluginfile.php/9/mod_folder/content/0/x.pdf", text: "x.pdf" },
  ], "moodle.ucl.ac.uk");
  assert.deepEqual(files.map((file) => file.path), ["Test 2 Problems.pdf", "sol/Solutions.pdf"]);
  assert.equal(files[1]?.url.includes("token="), false);
});

test("Cloudflare browser-check interstitial titles are recognised", async () => {
  const { isBrowserCheckTitle } = await import("../src/moodle/browser-client.js");
  assert.equal(isBrowserCheckTitle("Just a moment..."), true);
  assert.equal(isBrowserCheckTitle("My courses | UCL Moodle"), false);
});

test("Panopto SRT becomes merged, timestamped transcript lines", async () => {
  const { srtToTranscript } = await import("../src/moodle/panopto.js");
  const srt = "1\r\n00:00:00,000 --> 00:00:08,055\r\nSpeaker 1: Yeah. No.\r\n\r\n2\r\n00:00:08,055 --> 00:00:12,000\r\nSo today, springs.\r\n\r\n3\r\n00:01:02,000 --> 00:01:05,000\r\nSpeaker 2: Question?\r\n";
  const { text, cueCount } = srtToTranscript(srt);
  assert.equal(cueCount, 3);
  assert.deepEqual(text.split("\n"), ["[00:00:00] Speaker 1: Yeah. No. So today, springs.", "[00:01:02] Speaker 2: Question?"]);
});

test("Panopto speaker labels are only Speaker <n> or ALL-CAPS names, and only they carry forward", async () => {
  const { srtToTranscript } = await import("../src/moodle/panopto.js");
  const cue = (n: number, start: string, text: string) => `${n}\n${start},000 --> ${start},900\n${text}\n`;
  const srt = [
    cue(1, "00:00:01", "Speaker 1: Welcome back."),
    cue(2, "00:00:05", "Note: this is on the exam."),
    cue(3, "00:00:09", "Example 3: a mass on a spring."),
    cue(4, "00:01:00", "Step 1: write down Hooke's law."),
    cue(5, "00:02:00", "DR O'BRIEN-SMITH: Any questions?"),
    cue(6, "00:02:04", "JOHN: Is this assessed?"),
    cue(7, "00:03:00", "Yes, in week 5."),
    cue(8, "00:04:00", "Résumé: still speech."),
    cue(9, "00:05:00", "A: one letter is not a name."),
    cue(10, "00:05:30", "JOSÉ: Thanks."),
  ].join("\n");
  const { text, cueCount } = srtToTranscript(srt);
  assert.equal(cueCount, 10);
  assert.deepEqual(text.split("\n"), [
    "[00:00:01] Speaker 1: Welcome back. Note: this is on the exam. Example 3: a mass on a spring.",
    "[00:01:00] Speaker 1: Step 1: write down Hooke's law.",
    "[00:02:00] DR O'BRIEN-SMITH: Any questions?",
    "[00:02:04] JOHN: Is this assessed?",
    "[00:03:00] JOHN: Yes, in week 5.",
    "[00:04:00] JOHN: Résumé: still speech.",
    "[00:05:00] JOHN: A: one letter is not a name.",
    "[00:05:30] JOSÉ: Thanks.",
  ]);
});

test("Panopto captions without labels never invent a speaker from a capitalised prefix", async () => {
  const { srtToTranscript } = await import("../src/moodle/panopto.js");
  const srt = "1\n00:00:01,000 --> 00:00:03,000\nNote: units are metres.\n\n2\n00:01:10,000 --> 00:01:12,000\nThen we integrate.\n";
  assert.deepEqual(srtToTranscript(srt).text.split("\n"), ["[00:00:01] Note: units are metres.", "[00:01:10] Then we integrate."]);
});

test("Panopto session rows map to safe recording summaries", async () => {
  const { summarizeSessions, isPanoptoHost, panoptoListFrameInfo } = await import("../src/moodle/panopto.js");
  const rows = summarizeSessions([
    { DeliveryID: "ABCDEF01-2345-6789-ABCD-EF0123456789", SessionName: "Lecture", StartTime: "/Date(1795165202333)/", Duration: 7198.7, HasCaptions: true },
    { DeliveryID: "../../etc", SessionName: "bad" },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.recordingId, "abcdef01-2345-6789-abcd-ef0123456789");
  assert.equal(rows[0]?.durationMinutes, 120);
  assert.match(rows[0]?.recordedAt ?? "", /^2026-11-20T/);
  assert.equal(isPanoptoHost("ucl.cloud.panopto.eu"), true);
  assert.equal(isPanoptoHost("panopto.eu.evil.example"), false);
  assert.deepEqual(
    panoptoListFrameInfo("https://ucl.cloud.panopto.eu/Panopto/Pages/Sessions/List.aspx#folderID=%22ABCDEF01-2345-6789-ABCD-EF0123456789%22"),
    {
      origin: "https://ucl.cloud.panopto.eu",
      folderId: "abcdef01-2345-6789-abcd-ef0123456789",
    },
  );
  assert.equal(panoptoListFrameInfo("https://evil.example/Panopto/Pages/Sessions/List.aspx#folderID=abcdef01-2345-6789-abcd-ef0123456789"), undefined);
  assert.equal(panoptoListFrameInfo("https://ucl.cloud.panopto.eu/Panopto/Pages/Viewer/Default.aspx#folderID=abcdef01-2345-6789-abcd-ef0123456789"), undefined);
});

test("profile-page course links become a de-duplicated course list", async () => {
  const { coursesFromProfileLinks, isDataEndpointBlocked } = await import("../src/moodle/browser-client.js");
  const courses = coursesFromProfileLinks([
    { href: "https://moodle.ucl.ac.uk/user/view.php?id=7&course=56525", text: "ABCD0003: Example Module [T1] 26/27" },
    { href: "https://moodle.ucl.ac.uk/user/view.php?id=7&course=56525", text: "duplicate" },
    { href: "https://moodle.ucl.ac.uk/course/view.php?id=34", text: "Turnitin" },
    { href: "https://evil.example/user/view.php?id=7&course=9", text: "x" },
  ], "https://moodle.ucl.ac.uk");
  assert.deepEqual(courses.map((course) => [course.id, course.shortname]), [[56525, "ABCD0003"]]);
  assert.equal(isDataEndpointBlocked(new Error("MOODLE_AJAX_NOT_JSON: blocked")), true);
  assert.equal(isDataEndpointBlocked(new Error("other")), false);
});

test("a slow Panopto listing returns a retry message and the retry joins the same job", async () => {
  const { joinWithSoftDeadline } = await import("../src/moodle/panopto.js");
  const jobs = new Map<number, Promise<string>>();
  let starts = 0;
  let finish!: (value: string) => void;
  const start = () => {
    starts += 1;
    return new Promise<string>((resolve) => { finish = resolve; });
  };

  await assert.rejects(joinWithSoftDeadline(jobs, 1, start, 10, "still loading"), /still loading/);
  assert.equal(jobs.size, 1, "the job keeps running after the first caller gives up");

  const retry = joinWithSoftDeadline(jobs, 1, start, 1_000, "still loading");
  finish("listing");
  assert.equal(await retry, "listing");
  assert.equal(starts, 1, "the retry joined the in-flight job instead of starting another");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.size, 0, "settled jobs are forgotten");

  await assert.rejects(joinWithSoftDeadline(jobs, 2, () => Promise.reject(new Error("boom")), 1_000, "x"), /boom/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.size, 0, "failed jobs are forgotten so the next call starts fresh");
});

test("a stalled shared job is abandoned so later calls can start fresh", async () => {
  const { joinWithSoftDeadline } = await import("../src/moodle/panopto.js");
  const jobs = new Map<number, Promise<string>>();
  const never = () => new Promise<string>(() => undefined);
  await assert.rejects(joinWithSoftDeadline(jobs, 1, never, 1_000, "still loading", 20), /abandoned/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.size, 0);
  assert.equal(await joinWithSoftDeadline(jobs, 1, async () => "fresh", 1_000, "still loading"), "fresh");
});
