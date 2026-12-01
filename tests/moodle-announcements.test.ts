import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  buildAnnouncement,
  classifyAnnouncementLinks,
  listRowTime,
  parseMoodleTime,
  type DiscussionSnapshot,
  type ForumListSnapshot,
} from "../src/moodle/announcements.js";
import { BrowserMoodleClient } from "../src/moodle/browser-client.js";

const SITE = "https://moodle.ucl.ac.uk";
const FIXTURES = path.join("tests", "fixtures");

function forumList(): ForumListSnapshot {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, "moodle-forum-view-4.5.snapshot.json"), "utf8"));
}
function discussion(): DiscussionSnapshot {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, "moodle-forum-discuss-4.5.snapshot.json"), "utf8"));
}

test("forum list snapshot: discussion IDs, titles, pinned flag and row times", () => {
  const list = forumList();
  assert.deepEqual(list.discussions.map((d) => [d.discussionId, d.pinned]), [
    [900031, true],
    [900042, false],
    [900041, false],
    [900012, false],
  ]);
  assert.equal(list.discussions[1]?.title, "Peer assessment survey 2 is open (synthetic)");
  assert.equal(listRowTime(list.discussions[1]!.times), Date.parse("2026-11-24T09:15:00Z"));
});

test("announcement: subject, author, time, sanitised body, classified links, attachments and reply count", () => {
  const list = forumList();
  const announcement = buildAnnouncement(list.discussions[1]!, discussion(), SITE)!;
  assert.equal(announcement.title, "Peer assessment survey 2 is open (synthetic)");
  assert.equal(announcement.author, "Demo Lecturer");
  assert.equal(announcement.postedAt, "2026-11-24T09:15:00.000Z");
  assert.equal(announcement.url, `${SITE}/mod/forum/discuss.php?d=900042`);
  assert.match(announcement.body, /closes on Monday 1 December at 23:45/);
  assert.match(announcement.body, /- Rate each teammate honestly\./);
  assert.doesNotMatch(announcement.body, /notForTheConnector/);
  assert.equal(announcement.replyCount, 1);
  assert.deepEqual(announcement.attachments, ["marking-guide.pdf"]);
  assert.deepEqual(announcement.links, [
    { text: "Peer assessment survey 2", kind: "moodle-activity", activityType: "lti", moduleId: 900202, url: `${SITE}/mod/lti/view.php?id=900202` },
    { text: "department site", kind: "external", url: "https://example.org/marking-guide" },
    { text: "guide.pdf", kind: "moodle-file" },
  ]);
  // Authenticated Moodle file URLs are never returned.
  assert.doesNotMatch(JSON.stringify(announcement), /pluginfile|token=abc|user\/view\.php\?id=4242/);
});

test("link classification drops credential-bearing and non-https links", () => {
  const links = classifyAnnouncementLinks([
    { text: "a", href: "http://example.org/x" },
    { text: "b", href: "https://example.org/x?token=secret" },
    { text: "c", href: "javascript:alert(1)" },
    { text: "d", href: `${SITE}/course/view.php?id=5&section=2` },
    { text: "e", href: `${SITE}/mod/quiz/view.php?id=77&foo=bar` },
  ], SITE);
  assert.deepEqual(links, [
    { text: "d", kind: "moodle-page", url: `${SITE}/course/view.php?id=5&section=2` },
    { text: "e", kind: "moodle-activity", activityType: "quiz", moduleId: 77, url: `${SITE}/mod/quiz/view.php?id=77` },
  ]);
});

test("Moodle time parsing accepts ISO datetimes and unix seconds", () => {
  assert.equal(parseMoodleTime("1764000000"), 1764000000 * 1000);
  assert.equal(parseMoodleTime("2026-11-24T09:15:00+00:00"), Date.parse("2026-11-24T09:15:00Z"));
  assert.equal(parseMoodleTime("not a date"), undefined);
  assert.equal(parseMoodleTime(null), undefined);
});

// --- BrowserMoodleClient.announcements with stubbed pages --------------------

function stubClient(options: { forums: Array<{ moduleId: number; type: string; name: string }>; list?: ForumListSnapshot; posts?: Record<number, DiscussionSnapshot> }) {
  const client = new BrowserMoodleClient({
    siteUrl: SITE,
    profileDirectory: ".local/test-profile",
    channel: "msedge",
    headless: false,
  }) as any;
  const opened: string[] = [];
  client.courses = async () => [{ id: 900001, shortname: "DEMO1001" }];
  client.visibleActivities = async () => options.forums;
  client.openSessionPage = async (url: string) => {
    opened.push(url);
    const parsed = new URL(url);
    return {
      url: () => url,
      evaluate: async (fn: unknown) => {
        if (typeof fn === "string") return undefined;
        if (parsed.pathname === "/mod/forum/view.php") return options.list;
        const id = Number(parsed.searchParams.get("d"));
        const post = options.posts?.[id];
        if (!post) throw new Error("synthetic page failure");
        return post;
      },
    };
  };
  return { client: client as BrowserMoodleClient, opened };
}

function postFor(id: number, datetime: string, subject: string): DiscussionSnapshot {
  const base = discussion();
  return {
    ...base,
    discussionIdParam: String(id),
    postCount: 1,
    firstPost: { ...base.firstPost!, subject, datetime },
  };
}

test("announcements reads recent posts, keeps pinned ones in range, and stops at older discussions", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T12:00:00Z") });
  const { client, opened } = stubClient({
    forums: [
      { moduleId: 8100, type: "forum", name: "Ask a question" },
      { moduleId: 8000, type: "forum", name: "Announcements" },
    ],
    list: forumList(),
    posts: {
      900031: postFor(900031, "2026-09-29T07:00:00Z", "Module handbook (synthetic)"),
      900042: discussion(),
      900041: postFor(900041, "2026-11-18T14:00:00Z", "Room change (synthetic)"),
      900012: postFor(900012, "2026-09-22T08:00:00Z", "Welcome (synthetic)"),
    },
  });
  const result = await client.announcements(900001, { sinceDays: 14, limit: 5 }) as any;
  assert.equal(result.status, "ok");
  assert.equal(result.forum.moduleId, 8000);
  assert.deepEqual(result.announcements.map((a: { discussionId: number }) => a.discussionId), [900042, 900041]);
  // Pinned (old) post was opened and filtered; the old unpinned row was never opened.
  assert.deepEqual(opened, [
    `${SITE}/mod/forum/view.php?id=8000`,
    `${SITE}/mod/forum/discuss.php?d=900031`,
    `${SITE}/mod/forum/discuss.php?d=900042`,
    `${SITE}/mod/forum/discuss.php?d=900041`,
  ]);
  assert.match(result.notes.join(" "), /read-tracking/);
});

test("announcements honours limit and reports unreadable discussions as warnings", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T12:00:00Z") });
  const { client } = stubClient({
    forums: [{ moduleId: 8000, type: "forum", name: "News forum" }],
    list: forumList(),
    posts: { 900042: discussion() },
  });
  const result = await client.announcements(900001, { sinceDays: 120, limit: 1 }) as any;
  assert.deepEqual(result.announcements.map((a: { discussionId: number }) => a.discussionId), [900042]);
  assert.match(result.warnings[0], /900031 could not be read/);
});

test("announcements never reads a forum that is not named as announcements", async () => {
  const { client, opened } = stubClient({ forums: [{ moduleId: 8100, type: "forum", name: "Ask a question" }] });
  const result = await client.announcements(900001, { sinceDays: 14, limit: 5 }) as any;
  assert.equal(result.status, "no-announcements-forum");
  assert.deepEqual(opened, []);
});

test("announcements refuses courses that are not enrolled", async () => {
  const { client } = stubClient({ forums: [] });
  await assert.rejects(() => client.announcements(123, { sinceDays: 14, limit: 5 }), /not one of your enrolled Moodle courses/);
});

const browserChannel = process.env.UCL_TEST_BROWSER_CHANNEL;

test(
  "production forum extractors reproduce the committed snapshots in a real browser",
  { skip: browserChannel ? false : "set UCL_TEST_BROWSER_CHANNEL (e.g. msedge) to run the real-browser extractor check" },
  async () => {
    const { forumListFromFixtureHtml, discussionFromFixtureHtml } = await import("./activity-browser.js");
    assert.deepEqual(await forumListFromFixtureHtml(path.join(FIXTURES, "moodle-forum-view-4.5.html"), browserChannel!), forumList());
    assert.deepEqual(await discussionFromFixtureHtml(path.join(FIXTURES, "moodle-forum-discuss-4.5.html"), browserChannel!), discussion());
  },
);
