import assert from "node:assert/strict";
import { test } from "node:test";

import { folderScore, runRecordingsTool, startPanoptoSignin } from "../relay-worker/src/builtin/panopto.js";

const SITE = "https://panopto.example.edu";
const FOLDER = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";
const SESSION = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const course = { id: 42, fullname: "ABCD0001: Example Module [T1] 26/27", shortname: "ABCD0001_T1_26-27" };

test("folder matching prefers this year's folder for the course", () => {
  assert.equal(folderScore("ABCD0001: Example Module [T1] 26/27", course), 100);
  // Shortname without a year, as some universities use: the year comes from the full name.
  const plain = { id: 7, fullname: "ABCD0001 Example Module (26/27)", shortname: "ABCD0001" };
  assert.ok(folderScore("ABCD0001_26-27", plain) > folderScore("ABCD0001_25-26", plain));
  assert.equal(folderScore("ABCD0001_25-26", plain), 90);
  assert.equal(folderScore("ABCD0001_26-27", plain), 95);
  assert.equal(folderScore("ABCD00012_26-27", { id: 8, fullname: "x", shortname: "" }), 0, "an empty shortname matches nothing");
  assert.ok(folderScore("ABCD0001 Example Module 26/27", course) > folderScore("ABCD0001 Example Module 25/26", course));
  assert.equal(folderScore("WXYZ0002 Something else", course), 0);
});

test("sign-in redirects back to the Worker with a one-time state and no PKCE (Panopto refuses it)", () => {
  const { pending, authorizeUrl } = startPanoptoSignin(SITE, "https://worker.example", "client-id", "secret-secret-secret");
  const url = new URL(authorizeUrl);
  assert.equal(url.origin + url.pathname, `${SITE}/Panopto/oauth2/connect/authorize`);
  assert.equal(url.searchParams.get("redirect_uri"), "https://worker.example/setup/recordings/callback");
  assert.equal(url.searchParams.get("code_challenge"), null);
  assert.equal(url.searchParams.get("scope"), "openid api offline_access");
  assert.equal(url.searchParams.get("state"), pending.state);
  assert.ok(pending.state.length >= 20);
});

function fakeVault() {
  const saved: Record<string, unknown> = {};
  const cached: unknown[] = [];
  return {
    saved, cached,
    vault: {
      setValue: async (key: string, value: unknown) => { saved[key] = value; },
      getState: async () => ({ ...(saved.panopto ? { panopto: saved.panopto } : {}) }),
      rememberPanoptoFolder: async (courseId: number, folder: unknown) => { saved[`folder:${courseId}`] = folder; },
      cacheDocument: async (doc: unknown) => { cached.push(doc); },
    } as never,
  };
}

test("lists the course folder's recordings and reads a transcript, refreshing the token first", async () => {
  const seen: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(`${init?.method ?? "GET"} ${url.replace(SITE, "").split("?")[0]}`);
    if (url.endsWith("/oauth2/connect/token")) {
      assert.match(String(init?.body), /grant_type=refresh_token/);
      return Response.json({ access_token: "new-access", refresh_token: "rotated", expires_in: 3600 });
    }
    assert.equal(new Headers(init?.headers).get("authorization") ?? "Bearer new-access", "Bearer new-access");
    if (url.includes("/folders/search")) return Response.json({ Results: [{ Id: OTHER, Name: "ABCD0001 Example Module 25/26" }, { Id: FOLDER, Name: "ABCD0001: Example Module [T1] 26/27" }] });
    if (url.endsWith(`/sessions/${SESSION}`)) return Response.json({ Id: SESSION, Name: "Lecture 1", StartTime: "2026-10-05T09:00:00Z", Duration: 3000, FolderDetails: { Id: FOLDER.toUpperCase() } });
    if (url.includes(`/folders/${FOLDER}/sessions`)) return Response.json({ Results: [{ Id: SESSION, Name: "Lecture 1", StartTime: "2026-10-05T09:00:00Z", Duration: 3000, Urls: { ViewerUrl: `${SITE}/viewer` } }] });
    if (url.endsWith("/auth/legacyLogin")) return new Response(null, { status: 200, headers: [["set-cookie", ".ASPXAUTH=abc; path=/; secure"]] });
    if (url.includes("GenerateSRT.ashx")) {
      assert.equal(new Headers(init?.headers).get("cookie"), ".ASPXAUTH=abc");
      return new Response("1\n00:00:01,000 --> 00:00:03,000\nHello and welcome.\n\n2\n00:00:04,000 --> 00:00:06,000\nToday: vectors.\n");
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  try {
    const { vault, saved, cached } = fakeVault();
    const signin = { siteUrl: SITE, clientId: "id", clientSecret: "secret", refreshToken: "old", obtainedAt: "2026-12-01T00:00:00Z" };
    const listed = await runRecordingsTool({ vault, signin, course }, "moodle_recordings", { courseId: 42 });
    assert.equal(listed.ok, true);
    const body = JSON.parse((listed as { text: string }).text);
    assert.equal(body.recordings[0].recordingId, SESSION);
    assert.equal(body.recordings[0].durationMinutes, 50);
    assert.equal((saved.panopto as { refreshToken: string }).refreshToken, "rotated");
    assert.deepEqual((saved["folder:42"] as { folderId: string }).folderId, FOLDER);

    const read = await runRecordingsTool({ vault, signin: saved.panopto as never, course, cachedFolder: { folderId: FOLDER, name: "x", at: Date.now() } }, "moodle_recording_transcript", { courseId: 42, recordingId: SESSION });
    assert.equal(read.ok, true);
    assert.match((read as { text: string }).text, /Hello and welcome\. Today: vectors\./);
    assert.equal(cached.length, 1);
    assert.deepEqual(seen.filter((call) => !call.startsWith("GET ")), ["POST /Panopto/oauth2/connect/token"], "only the token refresh is a POST; everything else is a read");
  } finally {
    globalThis.fetch = original;
  }
});

async function withFetch<T>(handler: (url: string, init?: RequestInit) => Response | Promise<Response>, work: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
  try {
    return await work();
  } finally {
    globalThis.fetch = original;
  }
}

const fresh = { siteUrl: SITE, clientId: "id", clientSecret: "secret", refreshToken: "r1", accessToken: "a1", accessExpiresAt: Date.now() + 3_600_000, obtainedAt: "2026-12-01T00:00:00Z" };
const knownFolder = { folderId: FOLDER, name: "x", at: Date.now() };

test("a transcript is found by its own ID in one request, however many recordings the folder has", async () => {
  const seen: string[] = [];
  const result = await withFetch((url) => {
    seen.push(url.replace(SITE, "").split("?")[0]!);
    if (url.endsWith(`/sessions/${SESSION}`)) return Response.json({ Id: SESSION, Name: "Old lecture", FolderDetails: { Id: FOLDER } });
    if (url.endsWith("/auth/legacyLogin")) return new Response(null, { headers: [["set-cookie", ".ASPXAUTH=abc; path=/"]] });
    if (url.includes("GenerateSRT.ashx")) return new Response("1\n00:00:01,000 --> 00:00:02,000\nHi.\n");
    return new Response("unexpected", { status: 500 });
  }, () => runRecordingsTool({ vault: fakeVault().vault, signin: fresh, course, cachedFolder: knownFolder }, "moodle_recording_transcript", { recordingId: SESSION }));
  assert.equal(result.ok, true);
  assert.equal(JSON.parse((result as { text: string }).text).recording.title, "Old lecture");
  assert.ok(!seen.some((path) => path.includes("/folders/")), "no folder listing");
});

test("a recording from another folder, or one Panopto doesn't know, is refused", async () => {
  for (const answer of [Response.json({ Id: SESSION, Name: "Elsewhere", FolderDetails: { Id: OTHER } }), new Response("nope", { status: 404 })]) {
    const result = await withFetch((url) => url.endsWith(`/sessions/${SESSION}`) ? answer : new Response("unexpected", { status: 500 }),
      () => runRecordingsTool({ vault: fakeVault().vault, signin: fresh, course, cachedFolder: knownFolder }, "moodle_recording_transcript", { recordingId: SESSION }));
    assert.equal(result.ok, false);
    assert.match((result as { error: string }).error, /not in this course's Panopto folder/);
  }
});

test("when another call already rotated the refresh token, a refused refresh uses the new one instead of ending the connection", async () => {
  const { vault, saved } = fakeVault();
  saved.panopto = { ...fresh, refreshToken: "r2", accessToken: "a2", accessExpiresAt: Date.now() + 3_600_000 };
  const auth: string[] = [];
  const result = await withFetch((url, init) => {
    if (url.endsWith("/oauth2/connect/token")) return Response.json({ error: "invalid_grant" }, { status: 400 });
    auth.push(new Headers(init?.headers).get("authorization") ?? "");
    if (url.includes(`/folders/${FOLDER}/sessions`)) return Response.json({ Results: [] });
    return new Response("unexpected", { status: 500 });
  }, () => runRecordingsTool({ vault, signin: { ...fresh, accessExpiresAt: 0 }, course, cachedFolder: knownFolder }, "moodle_recordings", {}));
  assert.equal(result.ok, true);
  assert.deepEqual(auth, ["Bearer a2"]);
  assert.equal((saved.panopto as { invalidSince?: string }).invalidSince, undefined);
});

test("a refused refresh with no newer token ends the connection", async () => {
  const { vault, saved } = fakeVault();
  saved.panopto = { ...fresh, accessExpiresAt: 0 };
  const result = await withFetch((url) => url.endsWith("/oauth2/connect/token") ? Response.json({ error: "invalid_grant" }, { status: 400 }) : new Response("unexpected", { status: 500 }),
    () => runRecordingsTool({ vault, signin: { ...fresh, accessExpiresAt: 0 }, course, cachedFolder: knownFolder }, "moodle_recordings", {}));
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /invalid_grant/);
  assert.ok((saved.panopto as { invalidSince?: string }).invalidSince);
});
