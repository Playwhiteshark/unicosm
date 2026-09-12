import assert from "node:assert/strict";
import test from "node:test";

import { cookieAppliesToHost } from "../src/moodle/browser-state.js";

test("cookieAppliesToHost accepts exact Moodle host", () => {
  assert.equal(cookieAppliesToHost("moodle.ucl.ac.uk", "moodle.ucl.ac.uk"), true);
});

test("cookieAppliesToHost accepts parent-domain cookies applicable to Moodle", () => {
  assert.equal(cookieAppliesToHost(".ucl.ac.uk", "moodle.ucl.ac.uk"), true);
});

test("cookieAppliesToHost rejects unrelated identity-provider domains", () => {
  assert.equal(cookieAppliesToHost("login.microsoftonline.com", "moodle.ucl.ac.uk"), false);
});
