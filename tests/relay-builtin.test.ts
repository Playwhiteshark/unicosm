import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { anchors, htmlToText, mainRegion, pageTitle } from "../relay-worker/src/builtin/html.js";
import { mintAccess, sameSecret, setupLink, verifyAccess } from "../relay-worker/src/builtin/links.js";
import { launchUrl, normaliseMoodleAddress, tokenFromLink } from "../relay-worker/src/builtin/moodle.js";

const SECRET = "fake-pairing-secret";

test("setup access values verify only for the same secret, account and lifetime", async () => {
  const value = await mintAccess(SECRET, "account-a", 60_000);
  assert.equal(await verifyAccess(SECRET, "account-a", value), true);
  assert.equal(await verifyAccess(SECRET, "account-b", value), false);
  assert.equal(await verifyAccess("another-secret", "account-a", value), false);
  assert.equal(await verifyAccess(SECRET, "account-a", value.replace(/.$/, (c) => (c === "A" ? "B" : "A"))), false);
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
