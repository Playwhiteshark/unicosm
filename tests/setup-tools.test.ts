import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// Set before anything reads the settings folder.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "unicosm-setup-tools-"));
process.env.UNICOSM_HOME = home;
for (const name of ["UNICOSM_PROFILE", "UNICOSM_PROVIDERS", "UNICOSM_MODE", "UCL_MOODLE_URL", "UCL_MOODLE_TOKEN", "MOODLE_TOKEN", "UNICOSM_TIMETABLE_URL"]) delete process.env[name];
// Any existing file counts as an installed browser.
process.env.UNICOSM_BROWSER = process.execPath;
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { checkMoodleUrl, registerSetupTools, remainingSteps } = await import("../src/setup/tools.js");
type Options = Parameters<typeof registerSetupTools>[1];

interface Answer { isError?: boolean; content: Array<{ text: string }> }

/** The setup tools on a stand-in server, called like a client would. */
function setup(options: Partial<Options> = {}) {
  const tools = new Map<string, { config: Record<string, unknown>; handler: (input: unknown) => Promise<Answer> }>();
  const calls: string[] = [];
  registerSetupTools({ registerTool: (name: string, config: Record<string, unknown>, handler: (input: unknown) => Promise<Answer>) => tools.set(name, { config, handler }) } as never, {
    reload: async () => { calls.push("reload"); },
    release: async () => { calls.push("release"); },
    ...options,
  });
  const call = async (name: string, input: unknown = {}) => {
    const answer = await tools.get(name)!.handler(input);
    return { error: answer.isError === true, text: answer.content[0]!.text, json: answer.isError ? undefined : JSON.parse(answer.content[0]!.text) };
  };
  return { tools, calls, call };
}

test("only a public https address is taken as a Moodle", () => {
  assert.equal(checkMoodleUrl("https://moodle.example.edu/"), "https://moodle.example.edu");
  assert.equal(checkMoodleUrl(" https://example.edu/moodle/login/index.php?x=1 "), "https://example.edu/moodle");
  assert.equal(checkMoodleUrl("https://moodle.example.edu/my/"), "https://moodle.example.edu");
  for (const bad of ["http://moodle.example.edu", "https://127.0.0.1", "https://[::1]/", "https://localhost:8080", "https://moodle.internal", "https://me:pw@moodle.example.edu", "moodle.example.edu", "file:///etc"]) {
    assert.throws(() => checkMoodleUrl(bad), undefined, bad);
  }
});

test("what is left depends on the university, its parts, the browser and the sign-ins", () => {
  const steps = (plan: Record<string, unknown>) => remainingSteps(plan).map((step) => step.step);
  assert.deepEqual(steps({ configured: null, browser: { usable: true }, signins: {} }), ["university"]);
  assert.deepEqual(steps({ configured: { modules: ["timetable"] }, browser: { usable: false }, signins: {} }), ["browser", "moodle", "timetable"]);
  assert.deepEqual(steps({ configured: { modules: ["recordings", "union", "timetable"] }, browser: { usable: true }, signins: { moodle: true, recordings: true, union: false, timetableLinks: 1 } }), ["union"]);
});

test("setup from the chat: save, sign in, and the server loads each change", async () => {
  let finish: (() => void) | undefined;
  let opened = 0;
  const { tools, calls, call } = setup({
    waitMs: 20,
    runSignIn: (what) => {
      opened += 1;
      calls.push(`open ${what}`);
      return new Promise((resolve) => { finish = () => resolve({ status: "done" }); });
    },
  });

  assert.equal((tools.get("setup_check")!.config.annotations as { readOnlyHint: boolean }).readOnlyHint, true);
  assert.equal((tools.get("setup_save")!.config.annotations as { readOnlyHint: boolean }).readOnlyHint, false, "the client asks before saving");
  assert.equal((tools.get("setup_sign_in")!.config.annotations as { readOnlyHint: boolean }).readOnlyHint, false);

  const first = await call("setup_check");
  assert.equal(first.json.configured, null);
  assert.equal(first.json.left[0].step, "university");
  assert.ok(!first.text.includes(JSON.stringify(home).slice(1, -1)), "no folder names in the chat");

  const early = await call("setup_sign_in", { sign_in: "moodle" });
  assert.ok(early.error);
  assert.match(early.text, /setup_save first/);
  assert.equal(opened, 0);

  assert.match((await call("setup_save", {})).text, /Give either university/);
  assert.ok((await call("setup_save", { university: "nowhere" })).error);

  const saved = await call("setup_save", { university: "ucl", modules: ["timetable"] });
  assert.equal(saved.error, false, saved.text);
  assert.deepEqual(saved.json.saved.modules, ["timetable"]);
  assert.match(fs.readFileSync(path.join(home, "settings.env"), "utf8"), /UNICOSM_PROFILE=ucl/);
  assert.deepEqual(calls, ["reload"]);

  const other = await call("setup_sign_in", { sign_in: "union" });
  assert.match(other.text, /isn't turned on/);

  const waiting = await call("setup_sign_in", { sign_in: "moodle" });
  assert.equal(waiting.json.status, "waiting");
  assert.equal((await call("setup_sign_in", { sign_in: "moodle" })).json.status, "waiting");
  assert.equal(opened, 1, "asking again doesn't open a second window");
  assert.match((await call("setup_sign_in", { sign_in: "timetable" })).text, /still open/);
  assert.match((await call("setup_save", { university: "ucl" })).text, /still open/);

  finish!();
  const done = await call("setup_sign_in", { sign_in: "moodle" });
  assert.equal(done.json.status, "done");
  assert.deepEqual(calls, ["reload", "release", "open moodle", "reload"]);
});

test("switching university needs the student's yes", async () => {
  const { call } = setup();
  assert.equal((await call("setup_save", { university: "ucl", modules: [] })).error, false);
  const switched = await call("setup_save", { moodle_url: "https://moodle.example.edu" });
  assert.ok(switched.error);
  assert.match(switched.text, /replace_current/);
  const same = await call("setup_save", { moodle_url: "https://moodle.ucl.ac.uk/login/index.php", modules: ["timetable"] });
  assert.equal(same.json.saved.modules[0], "timetable", "the same Moodle keeps its profile");
  assert.match(fs.readFileSync(path.join(home, "settings.env"), "utf8"), /UNICOSM_PROFILE=ucl/);
});

test("a sign-in that fails says why and can be tried again", async () => {
  let attempts = 0;
  const { call, calls } = setup({
    runSignIn: async () => (++attempts === 1 ? { status: "failed", message: "The sign-in window was closed before sign-in finished." } : { status: "done" }),
  });
  await call("setup_save", { university: "ucl", modules: [] });
  const failed = await call("setup_sign_in", { sign_in: "moodle" });
  assert.ok(failed.error);
  assert.match(failed.text, /window was closed/);
  assert.equal((await call("setup_sign_in", { sign_in: "moodle" })).json.status, "done");
  assert.equal(calls.filter((name) => name === "reload").length, 2, "one for the save, one for the sign-in that worked");
});
