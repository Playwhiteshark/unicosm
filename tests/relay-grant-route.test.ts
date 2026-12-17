import assert from "node:assert/strict";
import { test } from "node:test";

import { grantStillAuthorized, routeForGrant } from "../relay-worker/src/grant-route.js";
import { REVIEWER_ACCOUNT_ID } from "../relay-worker/src/reviewer-demo.js";

const OWNER = "local_account";
const env = { DEV_ACCOUNT_ID: OWNER };

test("an owner grant routes to the paired helper and the Worker", () => {
  assert.deepEqual(routeForGrant(env, OWNER), { kind: "owner-device" });
  assert.equal(grantStillAuthorized(env, OWNER), true);
});

test("secrets left from a 0.4.x server-mode relay change nothing", () => {
  const leftover = { ...env, RUNTIME_URL: "https://runtime.example", RUNTIME_TOKEN: "o".repeat(48) };
  assert.deepEqual(routeForGrant(leftover, OWNER), { kind: "owner-device" });
});

test("the reviewer demo grant keeps its own route", () => {
  assert.deepEqual(routeForGrant(env, REVIEWER_ACCOUNT_ID), { kind: "reviewer" });
  assert.equal(grantStillAuthorized(env, REVIEWER_ACCOUNT_ID), true);
});

test("grants for any other account are refused and never fall back to the owner", () => {
  // A relay that once had extra accounts may still hold their grants and an
  // ACCOUNT_REGISTRY secret; both are now ignored.
  const legacy = { ...env, ACCOUNT_REGISTRY: JSON.stringify({ version: 1, accounts: [{ id: "second-student", enabled: true }] }) };
  for (const accountId of ["second-student", "nobody", "", "LOCAL_ACCOUNT", "admin"]) {
    assert.deepEqual(routeForGrant(legacy, accountId), { kind: "denied" }, accountId);
    assert.equal(grantStillAuthorized(legacy, accountId), false, accountId);
  }
  assert.deepEqual(routeForGrant(env, null), { kind: "denied" });
  for (const props of [undefined, null, 42, { id: OWNER }]) assert.equal(grantStillAuthorized(env, props), false);
});
