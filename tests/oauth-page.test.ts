import assert from "node:assert/strict";
import test from "node:test";

import { continuePage, pairingPage } from "../relay-worker/src/oauth-page.js";

function formAction(response: Response): string[] {
  const policy = response.headers.get("Content-Security-Policy") ?? "";
  const directive = policy.split(";").map((d) => d.trim()).find((d) => d.startsWith("form-action "));
  assert.ok(directive, "page must declare form-action");
  return directive.split(/\s+/).slice(1);
}

test("OAuth pairing page posts only to the Worker itself", () => {
  // Callbacks are reached through continuePage(), never by redirecting the form, so no assistant's
  // origin needs to be listed here and any MCP client (Gemini, Copilot, Cursor, ...) can sign in.
  assert.deepEqual(formAction(pairingPage("ChatGPT")), ["'self'"]);
});

test("continue page sends the browser to the callback with a refresh and a link", async () => {
  const callback = "https://oauth-redirect.googleusercontent.com/callback?code=abc&state=x\"y";
  const response = continuePage(callback, "Gemini <script>");
  assert.equal(response.status, 200);
  assert.deepEqual(formAction(response), ["'none'"]);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
  const html = await response.text();
  const escaped = "https://oauth-redirect.googleusercontent.com/callback?code=abc&amp;state=x%22y";
  assert.ok(html.includes(`<meta http-equiv="refresh" content="0;url=${escaped}">`));
  assert.ok(html.includes(`<a href="${escaped}">`));
  assert.ok(html.includes("Gemini &lt;script&gt;"));
  assert.equal(html.includes("<script"), false);
});

test("continue page keeps custom-scheme and loopback callbacks", async () => {
  for (const callback of ["cursor://anysphere.cursor-retrieval/oauth/callback?code=1", "http://127.0.0.1:33418/callback?code=1", "vscode://vscode.github-authentication/did-authenticate?code=1"]) {
    const response = continuePage(callback);
    assert.equal(response.status, 200, callback);
    assert.ok((await response.text()).includes(callback.replace(/&/g, "&amp;")), callback);
  }
});

test("continue page refuses schemes that would run in the Worker's own page", () => {
  for (const callback of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,hi", "vbscript:x", "blob:https://x/1", "file:///etc/passwd", "about:blank", "not a url"]) {
    assert.equal(continuePage(callback).status, 400, callback);
  }
});
