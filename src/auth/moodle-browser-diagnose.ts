import "../load-settings.js";

import fs from "node:fs/promises";
import path from "node:path";

import { chromium } from "playwright-core";

import { loadConfig } from "../config.js";
import { browserStorageStatePath, cookieAppliesToHost } from "../moodle/browser-state.js";
import { launchTarget } from "../browser/select.js";

type StoredCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
};

type StoredState = {
  cookies?: StoredCookie[];
  origins?: Array<{ origin: string }>;
};

async function probeStoredState(
  storageState: string,
  siteUrl: string,
  channel: string,
  headless: boolean,
) {
  const browser = await chromium.launch({ ...launchTarget(channel), headless });
  try {
    const context = await browser.newContext({ storageState });
    try {
      const page = await context.newPage();
      const dashboard = new URL("/my/courses.php", `${siteUrl}/`).toString();
      await page.goto(dashboard, { waitUntil: "domcontentloaded", timeout: 60_000 });

      const current = new URL(page.url());
      const expected = new URL(siteUrl);
      const signals = current.hostname === expected.hostname
        ? await page.evaluate(() => {
          const bodyClass = document.body?.className ?? "";
          const maybeM = (window as unknown as {
            M?: { cfg?: { sesskey?: string | null; userid?: string | number | null } };
          }).M;
          return {
            notLoggedIn: bodyClass.split(/\s+/).includes("notloggedin"),
            hasSesskey: typeof maybeM?.cfg?.sesskey === "string" && maybeM.cfg.sesskey.length > 0,
            hasUserId: maybeM?.cfg?.userid !== undefined && maybeM.cfg.userid !== null,
            hasLogoutLink: Boolean(document.querySelector('a[href*="/login/logout.php"]')),
            hasUserMenu: Boolean(
              document.querySelector('[data-region="user-menu"], .usermenu, [aria-label*="user" i][aria-haspopup="true"]'),
            ),
            courseLinkCount: document.querySelectorAll('a[href*="/course/view.php?id="]').length,
          };
        })
        : {
          notLoggedIn: true,
          hasSesskey: false,
          hasUserId: false,
          hasLogoutLink: false,
          hasUserMenu: false,
          courseLinkCount: 0,
        };

      const identitySignal = signals.hasUserId
        || signals.hasLogoutLink
        || signals.hasUserMenu
        || signals.courseLinkCount > 0;

      return {
        headless,
        finalHostMatchesMoodle: current.hostname === expected.hostname,
        finalPath: current.pathname,
        authenticated: current.hostname === expected.hostname
          && !signals.notLoggedIn
          && signals.hasSesskey
          && identitySignal,
        signals,
      };
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const config = loadConfig().moodle;
  const storageState = browserStorageStatePath(config.browserProfile);
  const raw = await fs.readFile(storageState, "utf8");
  const state = JSON.parse(raw) as StoredState;
  const hostname = new URL(config.siteUrl).hostname;
  const cookies = (state.cookies ?? []).filter((cookie) => cookieAppliesToHost(cookie.domain, hostname));

  const cookieMetadata = cookies.map((cookie) => ({
    name: cookie.name,
    domain: cookie.domain,
    path: cookie.path,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sessionCookie: cookie.expires < 0,
  }));

  const hasMoodleSessionCookie = cookies.some((cookie) => /^MoodleSession/i.test(cookie.name));

  const headlessProbe = await probeStoredState(storageState, config.siteUrl, config.browserChannel, true);
  const headedProbe = await probeStoredState(storageState, config.siteUrl, config.browserChannel, false);

  console.log(JSON.stringify({
    storageStatePath: path.relative(process.cwd(), storageState) || ".",
    moodleApplicableCookieCount: cookies.length,
    hasMoodleSessionCookie,
    cookies: cookieMetadata,
    storedOriginCount: state.origins?.length ?? 0,
    probes: {
      headless: headlessProbe,
      headed: headedProbe,
    },
    note: "Sanitized diagnostic: cookie values, storage values, user identity, course names/IDs and document contents are never printed.",
  }, null, 2));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Moodle browser state diagnostic failed: ${message}`);
  process.exitCode = 1;
});
