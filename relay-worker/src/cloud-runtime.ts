import type { DeviceToolCall, DeviceToolResult } from "./device-session.js";

/**
 * Always-on cloud runtime (Google Cloud Run) support.
 *
 * When RUNTIME_URL and RUNTIME_TOKEN are configured, the relay forwards tool
 * calls to the Cloud Run runtime over HTTPS instead of the paired-device
 * WebSocket. The relay stores no provider state: browser sign-in state lives
 * only in the runtime's private Cloud Storage object.
 */
export type CloudRuntimeEnv = {
  RUNTIME_URL?: string;
  RUNTIME_TOKEN?: string;
};

export function cloudRuntimeConfigured(env: CloudRuntimeEnv): env is { RUNTIME_URL: string; RUNTIME_TOKEN: string } {
  const url = env.RUNTIME_URL?.trim();
  const token = env.RUNTIME_TOKEN?.trim();
  return Boolean(url?.startsWith("https://") && token && token.length >= 32);
}

function runtimeTarget(env: CloudRuntimeTarget, pathname: string) {
  return { url: new URL(pathname, env.RUNTIME_URL.trim()).toString(), auth: `Bearer ${env.RUNTIME_TOKEN.trim()}` };
}

export async function forwardToCloudRuntime(
  env: { RUNTIME_URL: string; RUNTIME_TOKEN: string },
  call: DeviceToolCall,
  fetchImpl: typeof fetch = fetch,
): Promise<DeviceToolResult> {
  const failure = (error: string): DeviceToolResult => ({ type: "tool_result", requestId: call.requestId, ok: false, error });
  let response: Response;
  try {
    const target = runtimeTarget(env, "/call");
    response = await fetchImpl(target.url, {
      method: "POST",
      headers: { Authorization: target.auth, "Content-Type": "application/json" },
      body: JSON.stringify({ tool: call.tool, arguments: call.arguments }),
      signal: AbortSignal.timeout(call.deadlineMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return failure(timedOut
      ? "The cloud connector took too long to answer (it may have been starting up). Please retry."
      : "The cloud connector could not be reached. Please retry shortly.");
  }
  if (!response.ok) return failure(`The cloud connector returned HTTP ${response.status}.`);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return failure("The cloud connector returned an invalid response.");
  }
  if (typeof body !== "object" || body === null) return failure("The cloud connector returned an invalid response.");
  const record = body as Record<string, unknown>;
  if (record.ok === true && typeof record.content === "string") {
    return { type: "tool_result", requestId: call.requestId, ok: true, content: record.content };
  }
  return failure(typeof record.error === "string" ? record.error : "The cloud connector tool call failed.");
}

export type CloudRuntimeTarget = { RUNTIME_URL: string; RUNTIME_TOKEN: string };

const SIGNIN_LINK_LABEL = "ucl-study-signin-link-v1";
const SIGNIN_AUTH_TIMEOUT_MS = 10_000;
const SIGNIN_BUFFER_LIMIT = 64;

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  try {
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

async function hmac(key: Uint8Array<ArrayBuffer> | string, message: string): Promise<Uint8Array<ArrayBuffer>> {
  const raw = typeof key === "string" ? new TextEncoder().encode(key) : key;
  const imported = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, new TextEncoder().encode(message)));
}

/**
 * Relay-side check of a sign-in capability before any socket reaches a
 * runtime. Mirrors src/hosted/signin-token.ts: the key derives from that
 * account's own runtime token, so a link minted by runtime A never verifies
 * for runtime B, and the account binding inside the payload must match the
 * route the link was opened on. The runtime re-verifies and enforces single use.
 */
export async function verifySigninCapability(
  runtimeToken: string,
  token: string,
  expectedAccount: string | null,
  now: number = Date.now(),
): Promise<boolean> {
  return (await parseSigninCapability(runtimeToken, token, expectedAccount, now)) !== null;
}

export async function parseSigninCapability(
  runtimeToken: string,
  token: string,
  expectedAccount: string | null,
  now: number = Date.now(),
): Promise<{ nonce: string; expiresAt: number } | null> {
  if (token.length > 512) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const given = base64UrlToBytes(signature);
  if (!given) return null;
  const key = await hmac(runtimeToken.trim(), SIGNIN_LINK_LABEL);
  const expected = await hmac(key, payload);
  if (given.length !== expected.length) return null;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) mismatch |= expected[index]! ^ given[index]!;
  if (mismatch !== 0) return null;
  const bytes = base64UrlToBytes(payload);
  if (!bytes) return null;
  let record: Record<string, unknown>;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    record = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof record.e !== "number" || record.e <= now) return null;
  if (typeof record.n !== "string" || record.n.length === 0) return null;
  const bound = typeof record.a === "string" ? record.a : null;
  if (bound !== expectedAccount) return null;
  return { nonce: record.n, expiresAt: record.e };
}

/**
 * Bridge the sign-in page's WebSocket to one account's runtime /signin
 * WebSocket. The first client frame must carry a capability that verifies for
 * this account before the relay opens anything upstream.
 */
export async function proxySigninSocket(
  request: Request,
  runtime: CloudRuntimeTarget | null,
  expectedAccount: string | null,
  /** Durable single-use check; survives runtime restarts and scale-to-zero. */
  consumeNonce?: (nonce: string, expiresAt: number) => Promise<boolean>,
): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket upgrade.", { status: 426 });
  }
  if (!runtime || !cloudRuntimeConfigured(runtime)) return new Response("Cloud runtime is not configured.", { status: 503 });

  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();

  let upstream: WebSocket | null = null;
  let state: "auth" | "connecting" | "open" | "closed" = "auth";
  const pending: Array<string | ArrayBuffer> = [];
  const fail = (message: string, code: number) => {
    if (state === "closed") return;
    state = "closed";
    try { server.send(JSON.stringify({ type: "error", message })); } catch { /* closed */ }
    try { server.close(code, "sign-in refused"); } catch { /* closed */ }
    try { upstream?.close(1000, "sign-in refused"); } catch { /* closed */ }
  };
  const authTimer = setTimeout(() => {
    if (state === "auth") fail("This sign-in link is invalid or has expired. Ask the assistant for a new one.", 4401);
  }, SIGNIN_AUTH_TIMEOUT_MS);

  const closeBoth = (code: number, reason: string) => {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(authTimer);
    const safeCode = code === 1005 || code === 1006 ? 1000 : code;
    try { server.close(safeCode, reason); } catch { /* already closed */ }
    try { upstream?.close(safeCode, reason); } catch { /* already closed */ }
  };

  const connectUpstream = async (firstFrame: string) => {
    const target = runtimeTarget(runtime, "/signin");
    let socket: WebSocket | null = null;
    try {
      const upstreamResponse = await fetch(target.url, { headers: { Upgrade: "websocket", Authorization: target.auth } });
      socket = upstreamResponse.webSocket;
    } catch {
      socket = null;
    }
    if (!socket) {
      fail("The cloud browser could not start. Try again shortly.", 1011);
      return;
    }
    if (state !== "connecting") {
      try { socket.close(1000, "client gone"); } catch { /* closed */ }
      return;
    }
    const live = socket;
    upstream = live;
    live.accept();
    live.addEventListener("message", (event) => {
      try { server.send(event.data); } catch { live.close(1011, "client unavailable"); }
    });
    live.addEventListener("close", (event) => closeBoth(event.code, event.reason));
    live.addEventListener("error", () => closeBoth(1011, "upstream error"));
    state = "open";
    live.send(firstFrame);
    for (const message of pending.splice(0)) live.send(message);
  };

  server.addEventListener("message", (event) => {
    if (state === "open" && upstream) {
      try { upstream.send(event.data); } catch { server.close(1011, "upstream unavailable"); }
      return;
    }
    if (state === "connecting") {
      if (pending.length >= SIGNIN_BUFFER_LIMIT) fail("Too many inputs while connecting.", 1008);
      else pending.push(event.data);
      return;
    }
    if (state !== "auth") return;
    clearTimeout(authTimer);
    const data = typeof event.data === "string" ? event.data : "";
    let token: unknown;
    try {
      token = (JSON.parse(data) as { type?: unknown; token?: unknown }).token;
    } catch {
      token = undefined;
    }
    state = "connecting";
    void (async () => {
      const capability = typeof token === "string"
        ? await parseSigninCapability(runtime.RUNTIME_TOKEN, token, expectedAccount)
        : null;
      const valid = capability !== null
        && (!consumeNonce || await consumeNonce(capability.nonce, capability.expiresAt));
      if (!valid) {
        fail("This sign-in link is invalid or has expired. Ask the assistant for a new one.", 4403);
        return;
      }
      await connectUpstream(data);
    })();
  });
  server.addEventListener("close", (event) => closeBoth(event.code, event.reason));
  server.addEventListener("error", () => closeBoth(1011, "client error"));

  return new Response(null, { status: 101, webSocket: client });
}

export function signinPage(socketPath = "/signin/ws"): Response {
  if (!/^\/signin(\/a\/[A-Za-z0-9_-]{22,64})?\/ws$/.test(socketPath)) throw new Error("Invalid sign-in socket path.");
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="referrer" content="no-referrer">
<title>UCL Study Connector sign-in</title>
<style>
  :root { color-scheme: light dark; --bg:#f6f7f9; --fg:#14171f; --muted:#5b6270; --card:#fff; --line:#d9dde4; --accent:#3b2a7a; }
  @media (prefers-color-scheme: dark) { :root { --bg:#111318; --fg:#eef0f4; --muted:#9aa2b1; --card:#1b1e25; --line:#2c313b; --accent:#b8a6ff; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.45 system-ui, -apple-system, Segoe UI, sans-serif; }
  main { max-width:440px; margin:0 auto; padding:14px 16px 24px; }
  h1 { font-size:17px; margin:0 0 4px; }
  p { margin:0 0 10px; color:var(--muted); font-size:13px; }
  #screen { display:block; width:100%; aspect-ratio:400/760; background:var(--card); border:1px solid var(--line); border-radius:10px; touch-action:manipulation; cursor:pointer; object-fit:contain; }
  #status { min-height:20px; margin:8px 0; font-size:13px; }
  .row { display:flex; gap:6px; margin-top:8px; }
  input { flex:1; min-width:0; padding:10px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--fg); font-size:16px; }
  button { padding:10px 12px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--fg); font-size:14px; }
  button.primary { background:var(--accent); color:var(--bg); border-color:var(--accent); }
  .done { padding:14px; border-radius:10px; background:var(--card); border:1px solid var(--line); }
</style>
</head>
<body>
<main>
  <h1>Sign in to your UCL Study Connector</h1>
  <p>This is a live view of your private cloud browser. Tap the picture to click, and type into the box below to fill fields. Only UCL, Students' Union and Microsoft sign-in pages can load here.</p>
  <img id="screen" alt="Cloud browser view">
  <div id="status">Connecting...</div>
  <div class="row">
    <input id="text" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Tap a field above, then type here">
    <button id="send" class="primary">Type</button>
  </div>
  <div class="row">
    <button data-key="Enter">Enter</button>
    <button data-key="Backspace">⌫</button>
    <button data-key="Tab">Tab</button>
    <button data-scroll="-300">▲</button>
    <button data-scroll="300">▼</button>
    <button id="back">Back</button>
  </div>
  <div class="row"><label><input id="secret" type="checkbox"> Hide what I type (passwords)</label></div>
</main>
<script nonce="${nonce}">
(() => {
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get("t");
  history.replaceState(null, "", location.pathname);
  const statusEl = document.getElementById("status");
  const screen = document.getElementById("screen");
  const text = document.getElementById("text");
  const setStatus = (value) => { statusEl.textContent = value; };
  if (!token) { setStatus("This link is incomplete. Ask the assistant for a new sign-in link."); return; }

  let width = 400, height = 760, finished = false;
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + ${JSON.stringify(socketPath)});
  const send = (message) => { if (socket.readyState === 1) socket.send(JSON.stringify(message)); };
  socket.onopen = () => { send({ type: "auth", token }); setStatus("Starting your cloud browser..."); };
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.type === "frame") screen.src = "data:image/jpeg;base64," + message.data;
    else if (message.type === "ready") { width = message.width; height = message.height; setStatus("Complete the normal UCL sign-in below."); }
    else if (message.type === "status") setStatus(message.message);
    else if (message.type === "error") setStatus(message.message);
    else if (message.type === "done") {
      finished = true;
      document.querySelector("main").innerHTML = '<div class="done"><h1>Signed in</h1><p>Your cloud connector is signed in again. You can close this page and retry your request in ChatGPT.</p></div>';
    }
  };
  socket.onclose = () => { if (!finished) setStatus((statusEl.textContent || "") + " (connection closed)"); };

  screen.addEventListener("click", (event) => {
    const rect = screen.getBoundingClientRect();
    send({ type: "click", x: Math.round((event.clientX - rect.left) / rect.width * width), y: Math.round((event.clientY - rect.top) / rect.height * height) });
  });
  const typeText = () => { if (text.value) { send({ type: "text", text: text.value }); text.value = ""; } };
  document.getElementById("send").addEventListener("click", typeText);
  text.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); typeText(); send({ type: "key", key: "Enter" }); } });
  document.getElementById("secret").addEventListener("change", (event) => { text.type = event.target.checked ? "password" : "text"; });
  document.getElementById("back").addEventListener("click", () => send({ type: "back" }));
  for (const button of document.querySelectorAll("[data-key]")) button.addEventListener("click", () => send({ type: "key", key: button.dataset.key }));
  for (const button of document.querySelectorAll("[data-scroll]")) button.addEventListener("click", () => send({ type: "scroll", dy: Number(button.dataset.scroll) }));
})();
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
