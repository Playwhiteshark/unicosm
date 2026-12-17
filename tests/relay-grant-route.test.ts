import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { verifySigninCapability } from "../relay-worker/src/cloud-runtime.js";
import { newClientAttachment, readClientAttachment } from "../relay-worker/src/egress-client-streams.js";
import { grantStillAuthorized, routeForGrant } from "../relay-worker/src/grant-route.js";
import { REVIEWER_ACCOUNT_ID } from "../relay-worker/src/reviewer-demo.js";
import { mintSigninToken, signinKey, verifySigninToken } from "../src/hosted/signin-token.js";

const OWNER = "local_account";
const OWNER_TOKEN = "o".repeat(48);
const OWNER_RUNTIME = "https://ucl-study-runtime-abc-ew.a.run.app";

const withRuntime = { DEV_ACCOUNT_ID: OWNER, RUNTIME_URL: OWNER_RUNTIME, RUNTIME_TOKEN: OWNER_TOKEN };
const withoutRuntime = { DEV_ACCOUNT_ID: OWNER };

test("an owner grant routes to the owner's cloud runtime when one is configured", () => {
  const route = routeForGrant(withRuntime, OWNER);
  assert.deepEqual(route, { kind: "owner-runtime", runtime: { RUNTIME_URL: OWNER_RUNTIME, RUNTIME_TOKEN: OWNER_TOKEN } });
  assert.equal(grantStillAuthorized(withRuntime, OWNER), true);
});

test("an owner grant routes to the Worker and paired helper without a cloud runtime", () => {
  assert.deepEqual(routeForGrant(withoutRuntime, OWNER), { kind: "owner-device" });
  // A runtime URL without a usable token is not a runtime.
  assert.deepEqual(routeForGrant({ ...withoutRuntime, RUNTIME_URL: OWNER_RUNTIME, RUNTIME_TOKEN: "short" }, OWNER), { kind: "owner-device" });
  assert.equal(grantStillAuthorized(withoutRuntime, OWNER), true);
});

test("the reviewer demo grant keeps its own route", () => {
  assert.deepEqual(routeForGrant(withRuntime, REVIEWER_ACCOUNT_ID), { kind: "reviewer" });
  assert.equal(grantStillAuthorized(withRuntime, REVIEWER_ACCOUNT_ID), true);
});

test("grants for any other account are refused and never fall back to the owner", () => {
  // A relay that once had extra accounts may still hold their grants and an
  // ACCOUNT_REGISTRY secret; both are now ignored.
  const legacy = { ...withRuntime, ACCOUNT_REGISTRY: JSON.stringify({ version: 1, accounts: [{ id: "second-student", enabled: true }] }) };
  for (const accountId of ["second-student", "nobody", "", "LOCAL_ACCOUNT", "admin"]) {
    assert.deepEqual(routeForGrant(legacy, accountId), { kind: "denied" }, accountId);
    assert.equal(grantStillAuthorized(legacy, accountId), false, accountId);
  }
  assert.deepEqual(routeForGrant(withRuntime, null), { kind: "denied" });
  for (const props of [undefined, null, 42, { id: OWNER }]) assert.equal(grantStillAuthorized(withRuntime, props), false);
});

/** A link as an old per-account runtime minted it: same shape plus an "a" binding. */
function legacyBoundToken(runtimeToken: string, accountId: string): string {
  const payload = Buffer.from(JSON.stringify({
    p: "moodle",
    e: Date.now() + 60_000,
    n: crypto.randomBytes(9).toString("base64url"),
    a: accountId,
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", signinKey(runtimeToken)).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

test("owner sign-in links verify at the relay and the runtime; account-bound links do not", async () => {
  const owner = mintSigninToken(signinKey(OWNER_TOKEN), "moodle");
  assert.equal(await verifySigninCapability(OWNER_TOKEN, owner), true);
  assert.ok(verifySigninToken(signinKey(OWNER_TOKEN), owner));
  assert.equal(await verifySigninCapability("x".repeat(48), owner), false);
  assert.equal(await verifySigninCapability(OWNER_TOKEN, `${owner}x`), false);
  const expired = mintSigninToken(signinKey(OWNER_TOKEN), "moodle", 1_000, 1_000);
  assert.equal(await verifySigninCapability(OWNER_TOKEN, expired), false);

  // Correctly signed, but bound to an account: refused on both sides.
  for (const accountId of ["second-student", OWNER]) {
    const bound = legacyBoundToken(OWNER_TOKEN, accountId);
    assert.equal(await verifySigninCapability(OWNER_TOKEN, bound), false, accountId);
    assert.equal(verifySigninToken(signinKey(OWNER_TOKEN), bound), null, accountId);
  }
});

test("runtime sign-in links are single use", async () => {
  const { HostedRuntime } = await import("../src/hosted/runtime-server.js");
  const runtime = new HostedRuntime({
    runtimeToken: OWNER_TOKEN,
    relayOrigin: "https://relay.example",
    store: { label: "memory", load: async () => ({ cookies: [], origins: [] }), save: async () => {} } as never,
    config: { moodle: { siteUrl: "https://moodle.ucl.ac.uk" }, union: { siteUrl: "https://studentsunionucl.org" } } as never,
    channel: "chromium",
  });
  const link = new URL(runtime.mintLink("moodle"));
  assert.equal(link.pathname, "/signin");
  assert.equal(link.search, "");
  const token = new URLSearchParams(link.hash.slice(1)).get("t")!;
  assert.ok(runtime.consumeSigninToken(token));
  assert.equal(runtime.consumeSigninToken(token), null, "second use is refused");
  assert.equal(runtime.consumeSigninToken(legacyBoundToken(OWNER_TOKEN, "second-student")), null);
});

test("egress client attachments carry no account identity; older ones still read", () => {
  assert.deepEqual(newClientAttachment(), { role: "client", streams: [] });
  const older = { deserializeAttachment: () => ({ role: "client", connection: OWNER, streams: [[7, 3]] }), serializeAttachment: () => {} };
  assert.deepEqual(readClientAttachment(older), { role: "client", streams: [[7, 3]] });
});
