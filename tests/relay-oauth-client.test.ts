import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { continuePage } from "../relay-worker/src/oauth-page.js";
import { submitPairing, type PendingAuthorization } from "../src/chatgpt/relay-oauth-client.js";

const pending: PendingAuthorization = {
  authorizationUrl: "https://relay.example/authorize",
  codeVerifier: "synthetic-verifier",
  state: "synthetic-state &+",
};
const pairingCode = "synthetic-pairing-code";

function mockPairing(t: TestContext, response: Response) {
  return t.mock.method(globalThis, "fetch", async (input: unknown, init: RequestInit) => {
    assert.equal(input, pending.authorizationUrl);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.ok(init.body instanceof URLSearchParams);
    assert.equal(init.body.get("pairing_secret"), pairingCode);
    return response;
  });
}

function callbackUrl(state = pending.state, code = "synthetic-code &+"): URL {
  const callback = new URL("http://127.0.0.1:53682/callback");
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", state);
  return callback;
}

const responses = [
  { name: "continuation page", make: (url: URL) => continuePage(url, "Verifier") },
  { name: "legacy 302", make: (url: URL) => Response.redirect(url, 302) },
];

for (const { name, make } of responses) {
  test(`OAuth verifier preserves code and state from a ${name}`, async (t) => {
    const callback = callbackUrl();
    const fetchMock = mockPairing(t, make(callback));
    const result = await submitPairing(pending, pairingCode);
    assert.equal(result.href, callback.href);
    assert.equal(result.searchParams.get("code"), "synthetic-code &+");
    assert.equal(result.searchParams.get("state"), pending.state);
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  test(`OAuth verifier rejects mismatched state from a ${name}`, async (t) => {
    mockPairing(t, make(callbackUrl("different-state")));
    await assert.rejects(submitPairing(pending, pairingCode), /state did not match/);
  });

  test(`OAuth verifier rejects a missing code from a ${name}`, async (t) => {
    const callback = callbackUrl();
    callback.searchParams.delete("code");
    mockPairing(t, make(callback));
    await assert.rejects(submitPairing(pending, pairingCode), /did not contain an authorization code/);
  });
}

test("OAuth verifier rejects a page without a callback", async (t) => {
  mockPairing(t, new Response("<h1>Unexpected page</h1>"));
  await assert.rejects(submitPairing(pending, pairingCode), /did not return the callback address/);
});

test("OAuth verifier rejects a failed pairing response", async (t) => {
  mockPairing(t, new Response("Credentials were not accepted", { status: 401 }));
  await assert.rejects(submitPairing(pending, pairingCode), /returned 401; expected 200 or 302/);
});
