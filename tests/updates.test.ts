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
  const extension = await versionStatus("0.3.0", "extension", { fetchImpl: newer });
  assert.match(extension.update!, /releases\/latest\/download\/unicosm\.mcpb/);
  assert.doesNotMatch(extension.update!, /npx/, "the extension's student has no terminal");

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

test("version strings must be whole: digits of any length, an optional v, nothing before or after", () => {
  assert.equal(Math.sign(compareVersions("10.0.0", "9.0.0")!), 1);
  assert.equal(Math.sign(compareVersions("1.0.10", "1.0.9")!), 1);
  assert.equal(compareVersions(" 1.2.3 ", "1.2.3"), 0);
  assert.equal(compareVersions("1.2.3", "\tv1.2.3\n"), 0);
  for (const bad of ["x1.2.3", "1.2.3x", "1.2.3.4", "v", ""]) assert.equal(compareVersions(bad, "1.2.3"), null, bad);
});

test("each check sends one HEAD with Unicosm's own User-Agent; a different repository is asked separately", async () => {
  const { calls, fetchImpl } = redirectTo("https://github.com/someone/fork/releases/tag/v2.0.0");
  assert.equal(await latestReleaseVersion({ fetchImpl, repository: "someone/fork" }), "2.0.0");
  assert.equal(new Headers(calls[0]!.init?.headers).get("user-agent"), "Unicosm update check");
  assert.equal(calls[0]!.url, "https://github.com/someone/fork/releases/latest");
  await latestReleaseVersion({ fetchImpl });
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.url, "https://github.com/Playwhiteshark/unicosm/releases/latest");
});

test("a found version is kept exactly 12 hours; a failed check is retried after 1 hour", async () => {
  const good = redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0");
  let now = 5_000_000;
  await latestReleaseVersion({ fetchImpl: good.fetchImpl, now: () => now });
  now += 12 * 3_600_000 - 1;
  await latestReleaseVersion({ fetchImpl: good.fetchImpl, now: () => now });
  assert.equal(good.calls.length, 1);
  now += 1;
  await latestReleaseVersion({ fetchImpl: good.fetchImpl, now: () => now });
  assert.equal(good.calls.length, 2);

  resetUpdateCheck();
  let failures = 0;
  const failing = async () => { failures += 1; throw new Error("offline"); };
  now = 9_000_000;
  await latestReleaseVersion({ fetchImpl: failing, now: () => now });
  now += 3_600_000 - 1;
  await latestReleaseVersion({ fetchImpl: failing, now: () => now });
  assert.equal(failures, 1);
  now += 1;
  await latestReleaseVersion({ fetchImpl: failing, now: () => now });
  assert.equal(failures, 2);
});

test("only a 3xx redirect to a release tag counts; extra path, query or a missing header mean unknown", async () => {
  const cases: Array<[number, string | null]> = [
    [400, "https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0"],
    [299, "https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0"],
    [302, "https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0/extra"],
    [302, "https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0?x=1"],
    [302, "https://github.com/Playwhiteshark/unicosm/releases/tag/%E0%A4%A"],
    [302, null],
  ];
  for (const [status, location] of cases) {
    resetUpdateCheck();
    const fetchImpl = async () => new Response(null, { status, headers: location ? { location } : {} });
    assert.equal(await latestReleaseVersion({ fetchImpl }), null, `${status} ${location}`);
  }
  for (const status of [300, 301, 303, 307, 308]) {
    resetUpdateCheck();
    assert.equal(await latestReleaseVersion({ fetchImpl: redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/0.4.1", status).fetchImpl }), "0.4.1", String(status));
  }
});

test("no notice when this copy's own version can't be read, and the computer notice names the computer", async () => {
  const newer = redirectTo("https://github.com/Playwhiteshark/unicosm/releases/tag/v0.4.0").fetchImpl;
  assert.deepEqual(await versionStatus("dev", "computer", { fetchImpl: newer }), { version: "dev" });
  resetUpdateCheck();
  assert.match((await versionStatus("0.3.0", "computer", { fetchImpl: newer })).update!, /this computer runs 0\.3\.0/);
  resetUpdateCheck();
  assert.deepEqual(await versionStatus("0.3.0", "worker", { fetchImpl: async () => { throw new Error("offline"); } }), { version: "0.3.0" });
});

test("pre-releases compare part by part, numbers as numbers (semver)", () => {
  const order = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];
  for (let i = 0; i < order.length - 1; i += 1) {
    assert.equal(Math.sign(compareVersions(order[i]!, order[i + 1]!)!), -1, `${order[i]} < ${order[i + 1]}`);
    assert.equal(Math.sign(compareVersions(order[i + 1]!, order[i]!)!), 1, `${order[i + 1]} > ${order[i]}`);
  }
  assert.equal(compareVersions("1.0.0-rc.10", "1.0.0-rc.10"), 0);
  assert.equal(Math.sign(compareVersions("1.0.0-rc.10", "1.0.0-rc.2")!), 1);
});
