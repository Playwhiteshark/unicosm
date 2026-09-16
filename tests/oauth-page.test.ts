import assert from "node:assert/strict";
import test from "node:test";

import { pairingPage } from "../relay-worker/src/oauth-page.js";

test("OAuth pairing page permits the ChatGPT callback without widening form-action", () => {
  const response = pairingPage("ChatGPT");
  const policy = response.headers.get("Content-Security-Policy") ?? "";
  const formAction = policy
    .split(";")
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith("form-action "));

  assert.ok(formAction, "OAuth pairing page must declare form-action");
  const sources = formAction.split(/\s+/).slice(1);
  assert.ok(sources.includes("'self'"));
  assert.ok(sources.includes("https://chatgpt.com"));
  assert.equal(sources.includes("*"), false);
});
