import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";
import WebSocket, { type RawData } from "ws";

import {
  launchHostedBrowser,
  newStateContext,
  providerAuthenticated,
  providerStartUrl,
  signinHostAllowed,
  type HostedSites,
} from "./browser-auth.js";
import type { SigninProvider } from "./signin-token.js";
import type { HostedBrowserState } from "./state-store.js";

export const SIGNIN_VIEWPORT = { width: 400, height: 760 } as const;
const SESSION_LIMIT_MS = 10 * 60_000;
const AUTH_POLL_MS = 2_000;
const MAX_TEXT_CHARS = 512;
const ALLOWED_KEYS = new Set([
  "Enter", "Backspace", "Tab", "Escape", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space",
]);

export type SigninInput =
  | { type: "click"; x: number; y: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string }
  | { type: "scroll"; dy: number }
  | { type: "back" };

export function parseSigninInput(value: unknown): SigninInput | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const inRange = (n: unknown, max: number) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;
  switch (record.type) {
    case "click":
      return inRange(record.x, SIGNIN_VIEWPORT.width) && inRange(record.y, SIGNIN_VIEWPORT.height)
        ? { type: "click", x: record.x as number, y: record.y as number }
        : null;
    case "text":
      return typeof record.text === "string" && record.text.length > 0 && record.text.length <= MAX_TEXT_CHARS
        ? { type: "text", text: record.text }
        : null;
    case "key":
      return typeof record.key === "string" && ALLOWED_KEYS.has(record.key) ? { type: "key", key: record.key } : null;
    case "scroll":
      return typeof record.dy === "number" && Number.isFinite(record.dy) && Math.abs(record.dy) <= 5_000
        ? { type: "scroll", dy: record.dy }
        : null;
    case "back":
      return { type: "back" };
    default:
      return null;
  }
}

export type RemoteSigninOptions = {
  provider: SigninProvider;
  state: HostedBrowserState;
  sites: HostedSites;
  channel: string;
  onAuthenticated: (state: HostedBrowserState) => Promise<void>;
};

/**
 * One remote sign-in session: a headed hosted browser streamed to the user's
 * own device as JPEG frames, with clicks and typing sent back. The user types
 * credentials/MFA directly into the real UCL/Microsoft pages; the runtime never
 * inspects, stores or logs keystrokes. Navigation is limited to the provider
 * and identity-provider hosts. The session closes on success or after 10 min.
 */
export class RemoteSigninSession {
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private page: Page | undefined;
  private cdp: CDPSession | undefined;
  private finished = false;
  private pollTimer: NodeJS.Timeout | undefined;
  private limitTimer: NodeJS.Timeout | undefined;
  private inputTail: Promise<void> = Promise.resolve();

  constructor(private readonly socket: WebSocket, private readonly options: RemoteSigninOptions) {}

  async start(): Promise<void> {
    this.socket.on("message", (data) => this.onMessage(data));
    this.socket.on("close", () => void this.close());
    this.send({ type: "status", message: "Starting secure cloud browser..." });
    this.browser = await launchHostedBrowser(this.options.channel);
    if (this.finished) {
      await this.close();
      return;
    }
    this.context = await newStateContext(this.browser, this.options.state, { viewport: { ...SIGNIN_VIEWPORT } });
    await this.context.route("**/*", (route) => (
      signinHostAllowed(route.request().url()) ? route.continue() : route.abort("blockedbyclient")
    ));
    this.context.on("page", (page) => {
      void this.attach(page);
    });

    const page = await this.context.newPage();
    await this.attach(page);
    this.send({ type: "ready", provider: this.options.provider, ...SIGNIN_VIEWPORT });
    await page.goto(providerStartUrl(this.options.provider, this.options.sites), {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    }).catch(() => undefined);

    if (this.finished) return;
    this.pollTimer = setInterval(() => void this.checkAuthenticated(), AUTH_POLL_MS);
    this.limitTimer = setTimeout(() => {
      this.send({ type: "error", message: "Sign-in window expired after 10 minutes. Request a new link." });
      void this.close();
    }, SESSION_LIMIT_MS);
  }

  async close(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.pollTimer = undefined;
    this.limitTimer = undefined;
    this.finished = true;
    const browser = this.browser;
    this.browser = undefined;
    await browser?.close().catch(() => undefined);
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close(1000, "sign-in session closed");
  }

  private async attach(page: Page): Promise<void> {
    if (this.finished || !this.context) return;
    const previous = this.cdp;
    this.page = page;
    this.cdp = undefined;
    await previous?.send("Page.stopScreencast").catch(() => undefined);
    await previous?.detach().catch(() => undefined);

    const cdp = await this.context.newCDPSession(page);
    this.cdp = cdp;
    cdp.on("Page.screencastFrame", (frame: { data: string; sessionId: number }) => {
      if (cdp !== this.cdp) return;
      // Simple backpressure: skip frames while the client is still receiving.
      if (this.socket.bufferedAmount < 1_000_000) this.send({ type: "frame", data: frame.data });
      void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
    });
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 60,
      maxWidth: SIGNIN_VIEWPORT.width,
      maxHeight: SIGNIN_VIEWPORT.height,
      everyNthFrame: 1,
    });
    page.on("close", () => {
      if (this.page !== page || !this.context) return;
      const remaining = this.context.pages().filter((candidate) => !candidate.isClosed());
      const next = remaining[remaining.length - 1];
      if (next) void this.attach(next);
    });
  }

  private onMessage(data: RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString());
    } catch {
      return;
    }
    const input = parseSigninInput(parsed);
    if (!input) return;
    this.inputTail = this.inputTail.then(() => this.apply(input)).catch(() => undefined);
  }

  private async apply(input: SigninInput): Promise<void> {
    const page = this.page;
    if (!page || page.isClosed() || this.finished) return;
    switch (input.type) {
      case "click":
        await page.mouse.click(input.x, input.y);
        break;
      case "text":
        await page.keyboard.insertText(input.text);
        break;
      case "key":
        await page.keyboard.press(input.key === "Space" ? " " : input.key);
        break;
      case "scroll":
        await page.mouse.wheel(0, input.dy);
        break;
      case "back":
        await page.goBack({ timeout: 15_000 }).catch(() => undefined);
        break;
    }
  }

  private checking = false;
  private lastDataCheckNavigation = 0;

  private async checkAuthenticated(): Promise<void> {
    if (this.finished || !this.context || this.checking) return;
    this.checking = true;
    try {
      await this.checkAuthenticatedOnce();
    } finally {
      this.checking = false;
    }
  }

  /**
   * Moodle's pages can load while its data endpoint (/lib/ajax/service.php),
   * which the connector depends on, is still behind Cloudflare's check. Probe
   * it; if blocked, show that address in the live view so the user can tick
   * the check there, then return to Moodle.
   */
  private async moodleDataEndpointReady(page: Page): Promise<boolean> {
    if (this.options.provider !== "moodle") return true;
    const status = await page.evaluate(async () => {
      const cfg = (window as unknown as { M?: { cfg?: { sesskey?: string } } }).M?.cfg;
      if (!cfg?.sesskey) return "no-sesskey";
      const response = await fetch(`/lib/ajax/service.php?sesskey=${encodeURIComponent(cfg.sesskey)}&info=core_course_get_enrolled_courses_by_timeline_classification`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([{ index: 0, methodname: "core_course_get_enrolled_courses_by_timeline_classification", args: { classification: "all", limit: 1, offset: 0, sort: "fullname" } }]),
      });
      const text = await response.text();
      try {
        JSON.parse(text);
        return "ok";
      } catch {
        return "blocked";
      }
    }).catch(() => "blocked");
    if (status === "ok") return true;
    if (Date.now() - this.lastDataCheckNavigation > 20_000) {
      this.lastDataCheckNavigation = Date.now();
      this.send({ type: "status", message: "Moodle needs a quick Cloudflare check for the connector. Tick \"Verify you are human\" if it appears." });
      await page.goto(new URL("/lib/ajax/service.php", `${this.options.sites.moodle}/`).toString(), {
        waitUntil: "domcontentloaded",
        timeout: 45_000,
      }).catch(() => undefined);
    }
    return false;
  }

  private async checkAuthenticatedOnce(): Promise<void> {
    if (this.finished || !this.context) return;
    for (const page of this.context.pages()) {
      // After the check clears on the data-endpoint address, go back to Moodle.
      if (this.options.provider === "moodle" && /\/lib\/ajax\/service\.php$/.test(safePath(page.url()))) {
        const title = await page.title().catch(() => "");
        if (!/just a moment|security verification|attention required/i.test(title)) {
          await page.goto(new URL("/my/courses.php", `${this.options.sites.moodle}/`).toString(), {
            waitUntil: "domcontentloaded",
            timeout: 45_000,
          }).catch(() => undefined);
        }
        return;
      }
      if (!(await providerAuthenticated(this.options.provider, page, this.options.sites))) continue;
      if (!(await this.moodleDataEndpointReady(page))) return;
      if (this.finished) return;
      this.finished = true;
      this.send({ type: "status", message: "Signed in. Saving the session to your cloud connector..." });
      try {
        const state = await this.context.storageState() as HostedBrowserState;
        await this.options.onAuthenticated(state);
        this.send({ type: "done", provider: this.options.provider });
      } catch {
        this.send({ type: "error", message: "Signed in, but saving the session failed. Try again." });
      }
      await this.close();
      return;
    }
  }

  private send(message: Record<string, unknown>): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}

function safePath(value: string): string {
  try {
    return new URL(value).pathname;
  } catch {
    return "";
  }
}
