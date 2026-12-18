import assert from "node:assert/strict";
import { test } from "node:test";

import { checkMoodleSite } from "../src/auth/moodle-public-config.js";
import { launchAgentPlist, systemdUnit } from "../src/setup/autostart.js";
import { openCommand } from "../src/setup/open-browser.js";
import { timetableLinkPage } from "../src/timetable/link-page.js";

const answer = (body: string, init: ResponseInit = {}) => (async () => new Response(body, init)) as unknown as typeof fetch;

test("the Moodle check tells an allowed Moodle app, a bot check and a wrong address apart", async () => {
  const allowed = await checkMoodleSite("https://moodle.example.ac.uk", answer(JSON.stringify([{ error: false, data: { wwwroot: "https://moodle.example.ac.uk", sitename: "Example" } }])));
  assert.equal(allowed.status, "app-allowed");
  assert.equal(allowed.status === "app-allowed" && allowed.config.sitename, "Example");

  const challenged = await checkMoodleSite("https://moodle.example.ac.uk", answer("<html><head><title>Just a moment...</title></head></html>", { status: 403 }));
  assert.equal(challenged.status, "bot-check", "a bot check is not a no: the sign-in runs in a real browser");

  const off = await checkMoodleSite("https://moodle.example.ac.uk", answer(JSON.stringify([{ error: true, exception: { errorcode: "webservicesnotenabled" } }])));
  assert.equal(off.status, "not-confirmed");
  assert.match(off.status === "not-confirmed" ? off.detail : "", /webservicesnotenabled/);

  const notMoodle = await checkMoodleSite("https://example.com", answer("Method not allowed", { status: 405 }));
  assert.equal(notMoodle.status, "not-confirmed");

  const down = await checkMoodleSite("https://example.com", (async () => { throw new Error("ENOTFOUND"); }) as unknown as typeof fetch);
  assert.equal(down.status, "not-confirmed");
});

test("only plain http(s) addresses are handed to the system's opener", () => {
  assert.deepEqual(openCommand("http://127.0.0.1:5000/timetable/abc", "darwin"), { command: "open", args: ["http://127.0.0.1:5000/timetable/abc"] });
  assert.deepEqual(openCommand("http://127.0.0.1:5000/x", "win32").args.slice(-1), ["http://127.0.0.1:5000/x"]);
  assert.throws(() => openCommand("http://127.0.0.1/x&calc", "win32"));
  assert.throws(() => openCommand("file:///etc/passwd", "linux"));
});

test("login items carry the PATH a Dock-launched app lacks", () => {
  const launch = { command: "/opt/homebrew/bin/npx", args: ["-y", "unicosm-mcp@1.2.3", "helper"], env: { PATH: "/opt/homebrew/bin:/usr/bin" } };
  assert.match(launchAgentPlist(launch, "/tmp"), /<key>EnvironmentVariables<\/key>\s*<dict>\s*<key>PATH<\/key><string>\/opt\/homebrew\/bin:\/usr\/bin<\/string>/);
  assert.match(systemdUnit(launch), /^Environment="PATH=\/opt\/homebrew\/bin:\/usr\/bin"$/m);
  assert.doesNotMatch(launchAgentPlist({ command: "npx", args: ["helper"] }, "/tmp"), /EnvironmentVariables/);
});

test("the timetable page saves a checked link, shows a bad one's error, and stops after one link", async () => {
  let address = "";
  const saved: string[] = [];
  const done = timetableLinkPage({
    name: "Timetable",
    save: async (link) => {
      if (!link.startsWith("https://")) throw new Error("Use the calendar's https:// (or webcal://) link.");
      saved.push(link);
      return 12;
    },
    onListening: (url) => { address = url; },
  });
  while (!address) await new Promise((resolve) => setTimeout(resolve, 10));
  const origin = new URL(address).origin;

  assert.equal((await fetch(`${origin}/`)).status, 404, "only the address with the random part answers");
  const form = await fetch(address);
  assert.equal(form.status, 200);
  assert.match(form.headers.get("content-security-policy") ?? "", /form-action 'self'/);
  assert.match(await form.text(), /<form method="post">/);

  const post = (body: string) => fetch(address, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const bad = await post("action=save&link=<script>x</script>");
  assert.equal(bad.status, 400);
  const badText = await bad.text();
  assert.match(badText, /https:\/\//);
  assert.doesNotMatch(badText, /<script>x/, "nothing the student typed is echoed back as HTML");

  const good = await post(`action=save&link=${encodeURIComponent("https://calendar.example.ac.uk/feed.ics")}`);
  assert.equal(good.status, 200);
  assert.match(await good.text(), /12 events/);
  assert.deepEqual(await done, { outcome: "saved", events: 12 });
  assert.deepEqual(saved, ["https://calendar.example.ac.uk/feed.ics"]);
  assert.equal((await post("action=save&link=https://other").catch(() => undefined))?.status ?? 405, 405, "a second link is refused");
});

test("the timetable page can be skipped", async () => {
  let address = "";
  const done = timetableLinkPage({ name: "Timetable", save: async () => 1, onListening: (url) => { address = url; } });
  while (!address) await new Promise((resolve) => setTimeout(resolve, 10));
  await fetch(address, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "action=skip" });
  assert.deepEqual(await done, { outcome: "skipped" });
});
