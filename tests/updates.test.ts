import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { compareVersions, latestReleaseVersion, resetUpdateCheck, versionStatus } from "../src/updates.js";

beforeEach(() => resetUpdateCheck());

function redirectTo(location: string, status = 302) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(null, { status, headers: { location } });
  };
  return { calls, fetchImpl };
}

test("compareVersions orders releases numerically, with pre-releases first", () => {
  assert.equal(Math.sign(compareVersions("0.10.0", "0.9.9")!), 1);
  assert.equal(Math.sign(compareVersions("v1.0.0", "1.0.1")!), -1);
  assert.equal(compareVersions("1.2.3", "v1.2.3"), 0);
  assert.equal(Math.sign(compareVersions("1.0.0-beta.1", "1.0.0")!), -1);
  assert.equal(Math.sign(compareVersions("1.0.0", "1.0.0-rc.1")!), 1);
  assert.equal(compareVersions("latest", "1.0.0"), null);
  assert.equal(compareVersions("1.0", "1.0.0"), null);
});

test("the latest release comes from the redirect of /releases/latest, one HEAD request without following it", async () => {
  const { calls, fetchImpl } = redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0");
  assert.equal(await latestReleaseVersion({ fetchImpl }), "0.4.0");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://github.com/Playwhiteshark/unicosm/releases/latest");
  assert.equal(calls[0]!.init?.method, "HEAD");
  assert.equal(calls[0]!.init?.redirect, "manual");
});

test("the answer is remembered for 12 hours, then asked again", async () => {
  const { calls, fetchImpl } = redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0");
  let now = 1_000_000;
  await latestReleaseVersion({ fetchImpl, now: () => now });
  now += 11 * 3_600_000;
  await latestReleaseVersion({ fetchImpl, now: () => now });
  assert.equal(calls.length, 1);
  now += 2 * 3_600_000;
  await latestReleaseVersion({ fetchImpl, now: () => now });
  assert.equal(calls.length, 2);
});

test("anything unexpected means unknown, never an error", async () => {
  for (const fetchImpl of [
    redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/nightly").fetchImpl,
    redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0", 200).fetchImpl,
    redirectTo("https://github.com/Playwhiteshark/unicosm/releases").fetchImpl,
    async () => { throw new Error("offline"); },
  ]) {
    resetUpdateCheck();
    assert.equal(await latestReleaseVersion({ fetchImpl }), null);
  }
});

test("versionStatus adds an update notice only when a newer release exists", async () => {
  const newer = redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0").fetchImpl;
  const worker = await versionStatus("0.3.0", "worker", { fetchImpl: newer });
  assert.equal(worker.version, "0.3.0");
  assert.match(worker.update!, /0\.4\.0 is available; this Worker runs 0\.3\.0/);
  assert.match(worker.update!, /Actions, then Update Unicosm, then Run workflow/);
  resetUpdateCheck();
  const computer = await versionStatus("0.3.0", "computer", { fetchImpl: newer });
  assert.match(computer.update!, /unicosm-mcp@latest/);

  resetUpdateCheck();
  assert.deepEqual(await versionStatus("0.4.0", "worker", { fetchImpl: newer }), { version: "0.4.0" });
  resetUpdateCheck();
  assert.deepEqual(await versionStatus("0.5.0", "worker", { fetchImpl: newer }), { version: "0.5.0" });
});

test("UNICOSM_UPDATE_CHECK=off makes no request at all", async () => {
  const { calls, fetchImpl } = redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/v9.0.0");
  for (const check of ["off", "false", "0", "No"]) {
    assert.deepEqual(await versionStatus("0.3.0", "computer", { fetchImpl, check }), { version: "0.3.0" });
  }
  assert.equal(calls.length, 0);
  assert.ok((await versionStatus("0.3.0", "computer", { fetchImpl, check: "on" })).update);
});
