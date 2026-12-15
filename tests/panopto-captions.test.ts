import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCaptionFetch, deliveryInfoAccess } from "../src/moodle/panopto.js";

const SRT = "1\n00:00:01,000 --> 00:00:04,000\nNext week is the final test.\n\n";

// Panopto's real signed-out answer (captured 15 Dec 2026, unauthenticated).
const SIGNED_OUT_INFO = {
  DetailedErrorMessage: null,
  ErrorCode: 2,
  ErrorMessage: "Unauthorized access.",
  LoginRedirect: true,
  RedirectUrl: null,
};

test("DeliveryInfo distinguishes signed-in, signed-out and unknown", () => {
  assert.deepEqual(deliveryInfoAccess(200, SIGNED_OUT_INFO), { access: "signed-out", languages: [null] });
  assert.equal(deliveryInfoAccess(403, undefined).access, "signed-out");
  assert.equal(deliveryInfoAccess(500, undefined).access, "unknown");
  assert.equal(deliveryInfoAccess(0, undefined).access, "unknown");
  assert.equal(deliveryInfoAccess(200, { ErrorCode: 9 }).access, "unknown");
  assert.deepEqual(
    deliveryInfoAccess(200, { Delivery: { AvailableCaptions: [{ Language: 0 }, { Language: null }, { Language: 0 }] } }),
    { access: "signed-in", languages: [null, 0] },
  );
});

test("an empty caption answer while signed out is never reported as no captions", () => {
  // Signed out, GenerateSRT.ashx answers 200 with an empty body.
  assert.deepEqual(classifyCaptionFetch("signed-out", [""]), { kind: "signed-out" });
  assert.deepEqual(classifyCaptionFetch("unknown", [""]), { kind: "unconfirmed" });
});

test("no-captions needs confirmed access and an empty answer on every track", () => {
  assert.deepEqual(classifyCaptionFetch("signed-in", ["", " \n"]), { kind: "no-captions" });
  assert.deepEqual(classifyCaptionFetch("signed-in", ["", undefined]), { kind: "unconfirmed" });
  assert.deepEqual(classifyCaptionFetch("signed-in", ["<html><body>Sign in</body></html>"]), { kind: "unconfirmed" });
  assert.deepEqual(classifyCaptionFetch("signed-in", []), { kind: "unconfirmed" });
});

test("caption text is returned from whichever track has cues", () => {
  assert.deepEqual(classifyCaptionFetch("signed-in", ["", SRT]), { kind: "captions", srt: SRT });
  assert.deepEqual(classifyCaptionFetch("unknown", [SRT]), { kind: "captions", srt: SRT });
});
