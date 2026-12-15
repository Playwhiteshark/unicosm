import fs from "node:fs";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { unionStorageStatePath } from "./browser-state.js";
import { BrowserIdleLifecycle, DEFAULT_BROWSER_IDLE_TIMEOUT_MS } from "../browser/idle-lifecycle.js";
import { browserProxyOptions } from "../browser/proxy.js";
import { launchTarget } from "../browser/select.js";

export interface UnionBrowserConfig {
  siteUrl: string;
  profileDirectory: string;
  channel: string;
  headless: boolean;
  idleTimeoutMs?: number;
}

export const UNION_ACCOUNT_SECTIONS = [
  "memberships",
  "bookings",
  "tickets",
  "orders",
  "courses",
  "submissions",
  "elections",
  "saved",
] as const;

export type UnionAccountSection = (typeof UNION_ACCOUNT_SECTIONS)[number];

const SECTION_LABELS: Record<UnionAccountSection, readonly string[]> = {
  memberships: ["memberships"],
  bookings: ["bookings"],
  tickets: ["tickets"],
  orders: ["orders"],
  courses: ["courses & training", "courses"],
  submissions: ["submissions"],
  elections: ["elections"],
  saved: ["saved"],
};

const MAX_ACCOUNT_TEXT_CHARS = 40_000;

export class UnionBrowserClient {
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private page: Page | undefined;
  private opening: Promise<{ context: BrowserContext; page: Page }> | undefined;
  private readonly lifecycle: BrowserIdleLifecycle;

  constructor(private readonly config: UnionBrowserConfig) {
    this.lifecycle = new BrowserIdleLifecycle(config.idleTimeoutMs ?? DEFAULT_BROWSER_IDLE_TIMEOUT_MS, () =>
      this.closeBrowser(),
    );
  }

  get profileExists(): boolean {
    return fs.existsSync(unionStorageStatePath(this.config.profileDirectory));
  }

  async status() {
    return this.lifecycle.run(async () => {
      const { accountUrl } = await this.ensureAuthenticated();
      return {
        transport: "browser-session",
        site: this.config.siteUrl,
        authenticated: true,
        accountPath: redactPath(accountUrl, this.config.siteUrl),
      };
    });
  }

  async accountOverview() {
    return this.lifecycle.run(async () => {
      const { page, accountUrl } = await this.ensureAuthenticated();
      await page.goto(accountUrl, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      await this.assertAuthenticated(page);

      return {
        site: this.config.siteUrl,
        authenticated: true,
        accountPath: redactPath(page.url(), this.config.siteUrl),
        navigation: await this.accountNavigation(page),
        ...(await this.boundedMainText(page)),
        note: "This is authenticated My account content from Students' Union UCL, not a public listing scrape.",
      };
    });
  }

  async accountSection(section: UnionAccountSection) {
    return this.lifecycle.run(async () => {
      const { page, accountUrl } = await this.ensureAuthenticated();
      await page.goto(accountUrl, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      await this.assertAuthenticated(page);

      const labels = SECTION_LABELS[section];
      const targetUrl = await page.locator("a").evaluateAll(
        (anchors, expectedLabels) => {
          const labels = new Set((expectedLabels as string[]).map((label) => label.toLowerCase()));
          for (const anchor of anchors) {
            const element = anchor as HTMLAnchorElement;
            const label = (element.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
            if (labels.has(label)) return element.href;
          }
          return null;
        },
        [...labels],
      );

      if (typeof targetUrl !== "string" || !sameHost(targetUrl, this.config.siteUrl)) {
        throw new Error(`Authenticated Students' Union account did not expose the '${section}' section.`);
      }

      await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      await this.assertAuthenticated(page);

      return {
        site: this.config.siteUrl,
        authenticated: true,
        section,
        accountPath: redactPath(page.url(), this.config.siteUrl),
        ...(await this.boundedMainText(page)),
        note: "This is authenticated private account content from Students' Union UCL. It should take precedence over public listings for the student's own account state.",
      };
    });
  }

  async close(): Promise<void> {
    await this.lifecycle.closeNow();
  }

  private async closeBrowser(): Promise<void> {
    const context = this.context;
    const browser = this.browser;
    this.context = undefined;
    this.browser = undefined;
    this.page = undefined;
    this.opening = undefined;
    if (context) await context.close();
    if (browser?.isConnected()) await browser.close();
  }

  private async accountNavigation(page: Page): Promise<Array<{ label: string; path: string }>> {
    const tabs = await page
      .locator(
        "nav.tabs a, nav[aria-label*=account i] a, [role=tablist] a, .tabs a, .block-local-tasks-block a, .local-tasks a",
      )
      .evaluateAll((anchors) =>
        anchors.map((anchor) => {
          const element = anchor as HTMLAnchorElement;
          return {
            label: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
            href: element.href,
          };
        }),
      );

    const seen = new Set<string>();
    const navigation: Array<{ label: string; path: string }> = [];
    for (const tab of tabs) {
      if (!tab.label) continue;
      const pathValue = redactPath(tab.href, this.config.siteUrl);
      if (pathValue === "external" || pathValue === "unknown") continue;
      const key = `${tab.label.toLowerCase()}|${pathValue}`;
      if (seen.has(key)) continue;
      seen.add(key);
      navigation.push({ label: tab.label, path: pathValue });
    }
    return navigation;
  }

  private async boundedMainText(page: Page): Promise<{ text: string; truncated: boolean }> {
    const main = page.locator("main, #main-content, [role=main]").first();
    const rawText = await ((await main.count()) > 0 ? main.innerText() : page.locator("body").innerText());
    const normalized = rawText
      .replace(/\r/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const truncated = normalized.length > MAX_ACCOUNT_TEXT_CHARS;
    const text = truncated ? `${normalized.slice(0, MAX_ACCOUNT_TEXT_CHARS)}\n\n[truncated]` : normalized;
    return { text, truncated };
  }

  private async ensureAuthenticated(): Promise<{
    context: BrowserContext;
    page: Page;
    accountUrl: string;
  }> {
    if (!this.profileExists) {
      throw new Error(
        "Students' Union UCL is not authenticated locally. Run `study-connector signin union`, complete UCL sign-in, then retry.",
      );
    }

    const opened = await this.ensureOpen();
    await opened.page.goto(`${this.config.siteUrl}/`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await this.assertAuthenticated(opened.page);

    const accountUrl = await opened.page.locator("a").evaluateAll((anchors) => {
      const match = anchors.find((anchor) => /my\s+account/i.test(anchor.textContent ?? ""));
      return match instanceof HTMLAnchorElement ? match.href : null;
    });
    if (typeof accountUrl !== "string" || !sameHost(accountUrl, this.config.siteUrl)) {
      throw new Error("Authenticated Students' Union page did not expose a same-site My account link.");
    }

    return { ...opened, accountUrl };
  }

  private async assertAuthenticated(page: Page): Promise<void> {
    if (!sameHost(page.url(), this.config.siteUrl)) {
      throw new Error(
        "Students' Union browser session left the Union host. Run `study-connector signin union` locally and sign in again.",
      );
    }

    const current = new URL(page.url());
    if (current.pathname.startsWith("/user/login") || current.pathname.includes("/login-options")) {
      throw new Error(
        "Students' Union browser session is no longer authenticated. Run `study-connector signin union` locally and sign in again.",
      );
    }

    const authenticated = await page.evaluate(() => {
      const bodyClass = document.body?.className ?? "";
      const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a"));
      return (
        bodyClass.split(/\s+/).some((value) => /user-logged-in|logged-in/i.test(value)) ||
        anchors.some((anchor) => /\/user\/logout(?:$|[/?#])/i.test(anchor.href)) ||
        anchors.some((anchor) => /my\s+account/i.test(anchor.textContent ?? ""))
      );
    });

    if (!authenticated) {
      throw new Error(
        "Students' Union browser session could not confirm an authenticated account. Run `study-connector signin union` locally and sign in again.",
      );
    }
  }

  private async ensureOpen(): Promise<{ context: BrowserContext; page: Page }> {
    if (this.context && this.page && !this.page.isClosed()) {
      return { context: this.context, page: this.page };
    }
    if (this.opening) return this.opening;

    this.opening = (async () => {
      const browser = await chromium.launch({
        ...launchTarget(this.config.channel),
        headless: this.config.headless,
        ...browserProxyOptions(),
      });
      const context = await browser.newContext({
        storageState: unionStorageStatePath(this.config.profileDirectory),
        ...browserProxyOptions(),
      });
      const page = await context.newPage();
      this.browser = browser;
      this.context = context;
      this.page = page;
      return { context, page };
    })();

    try {
      return await this.opening;
    } finally {
      this.opening = undefined;
    }
  }
}

function sameHost(value: string, site: string): boolean {
  try {
    return new URL(value, `${site}/`).hostname === new URL(site).hostname;
  } catch {
    return false;
  }
}

function redactPath(value: string, site: string): string {
  try {
    const url = new URL(value, `${site}/`);
    if (url.hostname !== new URL(site).hostname) return "external";
    return url.pathname.replace(/\/\d+(?=\/|$)/g, "/:id");
  } catch {
    return "unknown";
  }
}
