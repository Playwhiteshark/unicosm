/**
 * `unicosm signin timetable --page`: a one-off page on this computer for pasting the timetable's
 * calendar link. An assistant setting Unicosm up can start it, and the link goes from the student's
 * clipboard straight into the settings folder: never through the chat or a terminal the assistant
 * reads. The page listens on 127.0.0.1 only, at an address with a random part, and stops after one
 * saved link, a skip, or 15 minutes.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";

import { openInBrowser } from "../setup/open-browser.js";

export interface LinkPageOptions {
  name: string;
  help?: string | undefined;
  site?: string | undefined;
  /** Checks and keeps the link; returns the number of events or throws a message for the student. */
  save: (link: string) => Promise<number>;
  /** For tests: don't open a browser, and report the address instead. */
  onListening?: (address: string) => void;
  timeoutMs?: number;
}

export type LinkPageResult = { outcome: "saved"; events: number } | { outcome: "skipped" } | { outcome: "timeout" };

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

function page(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Unicosm: timetable link</title><style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5}
input,button{font:inherit;padding:.7rem;width:100%;box-sizing:border-box;margin:.25rem 0 .75rem}.error{font-weight:600}.skip{background:none;border:1px solid #888}</style></head>
<body>${body}</body></html>`;
}

function formPage(options: LinkPageOptions, error?: string): string {
  const site = options.site ? `<p>Your timetable: <a href="${escapeHtml(options.site)}" target="_blank" rel="noreferrer">${escapeHtml(options.site)}</a></p>` : "";
  return page(`<h1>Add your timetable</h1>
<p>${escapeHtml(options.help ?? "Copy your timetable's calendar link (iCal, ICS or webcal) from your university's timetable site.")}</p>
${site}
<p>Already in Google Calendar or Outlook? The link you subscribed with works, or Google Calendar's "Secret address in iCal format".</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post"><label for="link">Calendar link</label><input id="link" name="link" autocomplete="off" required autofocus>
<button type="submit" name="action" value="save">Save</button></form>
<form method="post"><button class="skip" type="submit" name="action" value="skip">Skip for now (Moodle deadlines work without it)</button></form>
<p>The link stays on this computer, in Unicosm's settings folder.</p>`);
}

async function readForm(request: http.IncomingMessage): Promise<URLSearchParams> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > 16_384) throw new Error("too large");
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export function timetableLinkPage(options: LinkPageOptions): Promise<LinkPageResult> {
  const secret = randomBytes(18).toString("base64url");
  const path = `/timetable/${secret}`;
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (result: LinkPageResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      // Let the last page reach the browser before the server stops.
      setTimeout(() => { server.close(); server.closeAllConnections(); }, 200);
      if (result.outcome === "saved") process.stderr.write(`Saved "${options.name}" (${result.events} events in the calendar).\n`);
      if (result.outcome === "skipped") process.stderr.write("Skipped. Add it later with: unicosm signin timetable --page\n");
      if (result.outcome === "timeout") process.stderr.write("The timetable page closed after 15 minutes without a link. Run it again any time.\n");
      process.stdout.write(`${JSON.stringify({ timetable: result.outcome, ...(result.outcome === "saved" ? { events: result.events } : {}) })}\n`);
      resolve(result);
    };
    const server = http.createServer(async (request, response) => {
      if (request.url !== path) {
        response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
        return;
      }
      if (request.method === "GET") {
        response.writeHead(200, HEADERS).end(formPage(options));
        return;
      }
      if (request.method !== "POST" || finished) {
        response.writeHead(405, { "Content-Type": "text/plain" }).end("Not allowed");
        return;
      }
      let form: URLSearchParams;
      try {
        form = await readForm(request);
      } catch {
        response.writeHead(413, { "Content-Type": "text/plain" }).end("Too large");
        return;
      }
      if (form.get("action") === "skip") {
        response.writeHead(200, HEADERS).end(page("<h1>Skipped</h1><p>You can close this tab. Your assistant can add the timetable later.</p>"));
        finish({ outcome: "skipped" });
        return;
      }
      try {
        const events = await options.save(form.get("link") ?? "");
        response.writeHead(200, HEADERS).end(page(`<h1>Timetable added</h1><p>${events} events found. You can close this tab and go back to your assistant.</p>`));
        finish({ outcome: "saved", events });
      } catch (error) {
        response.writeHead(400, HEADERS).end(formPage(options, error instanceof Error ? error.message : String(error)));
      }
    });
    const timer = setTimeout(() => finish({ outcome: "timeout" }), options.timeoutMs ?? 15 * 60_000);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}${path}`;
      if (options.onListening) {
        options.onListening(url);
        return;
      }
      process.stderr.write(`Opening the timetable page in your browser. If it doesn't open, go to:\n${url}\n`);
      openInBrowser(url);
    });
  });
}
