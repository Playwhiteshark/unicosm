import assert from "node:assert/strict";
import { test } from "node:test";

// Moodle browser-transport and Panopto parsing helpers, used on a computer (local mode and the helper).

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
