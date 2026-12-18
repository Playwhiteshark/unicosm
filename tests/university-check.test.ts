import assert from "node:assert/strict";
import { test } from "node:test";

import { baseHost, checkUniversity, fingerprintPlatform, normaliseInput, scanCourses, universityCode } from "../src/setup/university-check.js";

test("the university's code and own domain come from a website, a Moodle host or an email", () => {
  assert.equal(universityCode("moodle.ucl.ac.uk"), "ucl");
  assert.equal(universityCode("intranet.euruni.net"), "euruni");
  assert.equal(universityCode("www.harvard.edu"), "harvard");
  assert.equal(baseHost("student.rug.nl"), "rug.nl");
  assert.equal(baseHost("moodle.example.ac.uk"), "example.ac.uk");
  assert.equal(normaliseInput("someone@student.rug.nl").host, "student.rug.nl");
  assert.equal(normaliseInput("https://moodle.example.ac.uk/login/index.php").toString(), "https://moodle.example.ac.uk/");
  assert.equal(normaliseInput("https://moodle.example.ac.uk/my/").toString(), "https://moodle.example.ac.uk/");
});

test("learning platforms are recognised from their pages", () => {
  const page = (text: string, url = "https://x.example", headers: Record<string, string> = {}) => ({ text, url, headers: new Headers(headers) });
  assert.equal(fingerprintPlatform(page('<script>M.cfg = {"wwwroot":"x"}</script><link href="/theme/boost/style.css">')), "moodle");
  assert.equal(fingerprintPlatform(page("", "https://x.example", { "x-canvas-meta": "a=1" })), "canvas");
  assert.equal(fingerprintPlatform(page('<a href="/d2l/login">')), "brightspace");
  assert.equal(fingerprintPlatform(page("", "https://x.example/webapps/login/")), "blackboard");
  assert.equal(fingerprintPlatform(page("<h1>Welcome to our university</h1>")), undefined);
});

/** A fake web: address prefix -> response. Anything else fails like an unknown host. */
function fakeWeb(routes: Record<string, () => Response>): typeof fetch {
  return (async (input: string | URL) => {
    const url = String(input);
    const match = Object.keys(routes).filter((key) => url.startsWith(key)).sort((a, b) => b.length - a.length)[0];
    if (!match) throw new Error("ENOTFOUND");
    const response = routes[match]!();
    if (!response.url) Object.defineProperty(response, "url", { value: url });
    return response;
  }) as unknown as typeof fetch;
}
const moodleApp = () => new Response(JSON.stringify([{ error: false, data: { wwwroot: "https://moodle.example.ac.uk", sitename: "Example Moodle", typeoflogin: 2 } }]));
const challenge = () => new Response("<title>Just a moment...</title>", { status: 403 });

test("the check finds Moodle from the university's website, with Talis and Panopto", async () => {
  const result = await checkUniversity("example.ac.uk", {
    fetchImpl: fakeWeb({
      "https://example.ac.uk": () => new Response("<h1>Example University</h1>"),
      "https://moodle.example.ac.uk/lib/ajax/service-nologin.php": moodleApp,
      "https://example.rl.talis.com": () => new Response("Talis Aspire reading lists"),
      "https://example.cloud.panopto.eu/Panopto": () => new Response("Panopto"),
    }),
  });
  assert.equal(result.learningPlatform.status, "works");
  assert.equal(result.learningPlatform.value, "https://moodle.example.ac.uk");
  assert.match(result.learningPlatform.moodleLogin ?? "", /browser/);
  assert.equal(result.readingLists.value, "https://example.rl.talis.com");
  assert.equal(result.recordings.value, "https://example.cloud.panopto.eu");
  assert.equal(result.library.status, "find", "nothing is guessed");
  assert.deepEqual(result.profileDraft?.modules, ["recordings", "timetable", "readinglists"]);
  assert.equal(result.profileDraft?.panoptoUrl, "https://example.cloud.panopto.eu");
});

test("a bot check counts as Moodle only where the address says Moodle", async () => {
  const result = await checkUniversity("example.ac.uk", {
    fetchImpl: fakeWeb({ "https://example.ac.uk": challenge, "https://moodle.example.ac.uk": challenge }),
  });
  assert.equal(result.learningPlatform.value, "https://moodle.example.ac.uk", "not the website that showed the challenge");
  const none = await checkUniversity("example.ac.uk", { fetchImpl: fakeWeb({ "https://example.ac.uk": challenge }) });
  assert.equal(none.learningPlatform.status, "find");
  assert.match(none.learningPlatform.detail, /bot check/);
});

test("Moodle with the app switched off, Canvas and a platform behind a sign-in redirect", async () => {
  const off = await checkUniversity("https://moodle.example.ac.uk", {
    fetchImpl: fakeWeb({
      "https://moodle.example.ac.uk/lib/ajax": () => new Response(JSON.stringify([{ error: true, exception: { errorcode: "enablewsdescription" } }])),
      "https://moodle.example.ac.uk": () => new Response('<script>M.cfg = {}</script><link href="/theme/boost/x.css">'),
    }),
  });
  assert.equal(off.learningPlatform.status, "not-possible");
  assert.equal(off.profileDraft, undefined);

  const canvas = await checkUniversity("example.edu", { fetchImpl: fakeWeb({ "https://canvas.example.edu": () => new Response("", { headers: { "x-canvas-meta": "a" } }) }) });
  assert.equal(canvas.learningPlatform.system, "Canvas");
  assert.equal(canvas.learningPlatform.status, "new-code");

  // Like the real thing, the platform's address sends straight on to the university's sign-in page.
  const signIn = () => {
    const response = new Response("<form>Sign in</form>");
    Object.defineProperty(response, "url", { value: "https://signon.example.nl/sso" });
    return response;
  };
  const brightspace = await checkUniversity("someone@student.example.nl", { fetchImpl: fakeWeb({ "https://brightspace.example.nl": signIn }) });
  assert.equal(brightspace.learningPlatform.system, "Brightspace (D2L)");
  assert.equal(brightspace.learningPlatform.value, "https://brightspace.example.nl");
});

test("the course scan counts recording systems from outlines only", async () => {
  const calls: string[] = [];
  const outlines: Record<number, unknown> = {
    1: [{ modules: [{ modname: "lti", name: "Lecture recordings (Panopto)" }, { modname: "resource", name: "Slides" }] }],
    2: [{ modules: [{ modname: "url", name: "Week 1", url: "https://example.echo360.org.uk/section/1" }] }],
    3: [{ modules: [{ modname: "lti", name: "Panopto" }] }],
  };
  const client = {
    call: async (name: string, params: Record<string, unknown> = {}) => {
      calls.push(name);
      if (name === "core_webservice_get_site_info") return { userid: 7 };
      if (name === "core_enrol_get_users_courses") return [{ id: 1 }, { id: 2 }, { id: 3 }];
      if (name === "core_course_get_contents") return outlines[params.courseid as number];
      throw new Error(`unexpected ${name}`);
    },
  } as never;
  const scan = await scanCourses(client);
  assert.deepEqual(scan, { checked: 3, recordingSystems: { panopto: 2, echo360: 1 } });
  assert.deepEqual([...new Set(calls)], ["core_webservice_get_site_info", "core_enrol_get_users_courses", "core_course_get_contents"]);
});
