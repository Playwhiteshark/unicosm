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

function runtimeTarget(env: { RUNTIME_URL: string; RUNTIME_TOKEN: string }, pathname: string) {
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

/** Bridge the sign-in page's WebSocket to the runtime's /signin WebSocket. */
export async function proxySigninSocket(
  request: Request,
  env: CloudRuntimeEnv,
): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket upgrade.", { status: 426 });
  }
  if (!cloudRuntimeConfigured(env)) return new Response("Cloud runtime is not configured.", { status: 503 });

  const target = runtimeTarget(env, "/signin");
  const upstreamResponse = await fetch(target.url, {
    headers: { Upgrade: "websocket", Authorization: target.auth },
  });
  const upstream = upstreamResponse.webSocket;
  if (!upstream) return new Response("Cloud runtime refused the sign-in connection.", { status: 502 });

  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  upstream.accept();
  server.accept();

  server.addEventListener("message", (event) => {
    try {
      upstream.send(event.data);
    } catch {
      server.close(1011, "upstream unavailable");
    }
  });
  upstream.addEventListener("message", (event) => {
    try {
      server.send(event.data);
    } catch {
      upstream.close(1011, "client unavailable");
    }
  });
  const closeBoth = (code: number, reason: string) => {
    const safeCode = code === 1005 || code === 1006 ? 1000 : code;
    try { server.close(safeCode, reason); } catch { /* already closed */ }
    try { upstream.close(safeCode, reason); } catch { /* already closed */ }
  };
  server.addEventListener("close", (event) => closeBoth(event.code, event.reason));
  upstream.addEventListener("close", (event) => closeBoth(event.code, event.reason));
  server.addEventListener("error", () => closeBoth(1011, "client error"));
  upstream.addEventListener("error", () => closeBoth(1011, "upstream error"));

  return new Response(null, { status: 101, webSocket: client });
}

export function signinPage(): Response {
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
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/signin/ws");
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
