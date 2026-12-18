// The pairing form only ever posts to this Worker. After a good pairing code the Worker answers with
// continuePage() rather than redirecting the form submission: browsers apply form-action to every
// redirect that follows a form, so a redirect would only reach callbacks listed here, and some
// assistants' callbacks (Gemini's, VS Code's) forward again to further origins.
const HTML_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Type": "text/html; charset=utf-8",
} as const;

const CONTINUE_HEADERS = {
  ...HTML_HEADERS,
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
} as const;

/** Schemes that would run in, or read from, this page's origin instead of leaving it. */
const UNSAFE_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "blob:", "file:", "about:"]);

/**
 * Send the browser back to the assistant after authorization (or an authorization error) without a
 * redirect from the form submission: a refresh to the callback, plus a link in case the browser
 * waits (a custom scheme such as cursor:// may ask first). The callback is the redirect URI the
 * OAuth library already matched against the client's registration; dangerous schemes are refused anyway.
 */
export function continuePage(redirectTo: string | URL, clientName = "your assistant"): Response {
  let target: URL;
  try {
    target = new URL(String(redirectTo));
  } catch {
    return new Response("Invalid redirect", { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (UNSAFE_SCHEMES.has(target.protocol)) {
    return new Response("Invalid redirect", { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const href = escapeHtml(target.href);
  const safeClient = escapeHtml(clientName);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${href}">
<title>Returning to ${safeClient}</title>
<style>
body{font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;line-height:1.5}a{font-weight:600}
</style>
</head>
<body>
<h1>Returning to ${safeClient}</h1>
<p>If nothing happens, <a href="${href}">continue to ${safeClient}</a>.</p>
</body>
</html>`;
  return new Response(html, { status: 200, headers: CONTINUE_HEADERS });
}

export function pairingPage(clientName: string, error?: string, reviewerEnabled = false): Response {
  const safeClient = escapeHtml(clientName);
  const errorMarkup = error ? `<p class="error">${escapeHtml(error)}</p>` : "";
  const reviewerMarkup = reviewerEnabled ? `
<hr>
<h2>Plugin review demo</h2>
<p>OpenAI reviewers can use the supplied demo username and password. This account contains synthetic data only and does not require a paired device.</p>
<form method="post">
<label for="reviewer_username">Demo username</label>
<input id="reviewer_username" name="reviewer_username" autocomplete="username" required>
<label for="reviewer_password">Demo password</label>
<input id="reviewer_password" name="reviewer_password" type="password" autocomplete="current-password" required>
<button type="submit">Authorize demo account</button>
</form>` : "";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect Unicosm</title>
<style>
body{font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;line-height:1.5}input,button{font:inherit;padding:.7rem;width:100%;box-sizing:border-box;margin:.25rem 0 .75rem}button{margin-top:.5rem}.error{font-weight:600}hr{margin:2rem 0}
</style>
</head>
<body>
<h1>Connect Unicosm</h1>
<p><strong>${safeClient}</strong> is requesting read-only access to Unicosm.</p>
<p>For normal use, enter your private pairing code. Your UCL password is never stored; sign-in sessions stay in your own connector runtime.</p>
${errorMarkup}
<form method="post">
<label for="pairing_secret">Pairing code</label>
<input id="pairing_secret" name="pairing_secret" type="password" autocomplete="off" required>
<button type="submit">Authorize paired connector</button>
</form>
${reviewerMarkup}
</body>
</html>`;
  return new Response(html, { status: error ? 401 : 200, headers: HTML_HEADERS });
}

export function constantTimeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  const length = Math.max(a.length, b.length);
  let mismatch = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) {
    mismatch |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return mismatch === 0;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}
