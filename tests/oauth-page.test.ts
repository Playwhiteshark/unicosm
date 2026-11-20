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

test("OAuth pairing page also permits Claude web and loopback (Claude Code) callbacks only", () => {
  const policy = pairingPage("Claude").headers.get("Content-Security-Policy") ?? "";
  const sources = (policy.split(";").map((d) => d.trim()).find((d) => d.startsWith("form-action ")) ?? "")
    .split(/\s+/)
    .slice(1);
  for (const expected of ["https://claude.ai", "https://claude.com", "http://localhost:*", "http://127.0.0.1:*"]) {
    assert.ok(sources.includes(expected), expected);
  }
  assert.equal(sources.some((source) => source === "https:" || source === "http:" || source.startsWith("https://*")), false);
});
