import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { chromium, type BrowserContext, type Page } from "playwright-core";

import { browserStorageStatePath, cookieAppliesToHost } from "../moodle/browser-state.js";
import { launchTarget, resolveBrowser } from "../browser/select.js";
import { dataPath } from "../paths.js";

const DEFAULT_SITE = "https://moodle.ucl.ac.uk";
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const LOGIN_POLL_MS = 500;

interface AuthSnapshot {
  authenticated: boolean;
  onMoodle: boolean;
  loginLikePage: boolean;
  hasLogoutLink: boolean;
  hasUserMenu: boolean;
  hasSesskey: boolean;
  courseLinkCount: number;
}

interface AuthenticatedPage {
  page: Page;
  snapshot: AuthSnapshot;
}

interface CourseProbe {
  loaded: boolean;
  sectionCount: number;
  activityCount: number;
  directPluginfileLinkCount: number;
  moduleTypes: string[];
}

interface BrowserProbeReport {
  generatedAt: string;
  site: string;
  browserChannel: string;
  profileDirectory: string;
  authenticated: boolean;
  finalPath: string;
  pageTitle: string;
  hasMoodleSesskey: boolean;
  detectedCourseCount: number;
  sampleCourseProbe?: CourseProbe;
  restEndpoint: {
    status: number | null;
    contentType: string | null;
    responseClass: "invalid-token" | "missing-parameter" | "other" | "unreachable";
  };
  notes: string[];
}

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function normalizeSite(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error("UCL Moodle site URL must use HTTPS.");
  return url.toString().replace(/\/$/, "");
}

function siteUrl(site: string, pathname: string): string {
  return new URL(pathname, `${site}/`).toString();
}

function safeFinalPath(value: string): string {
  try {
    const url = new URL(value);
    return url.pathname;
  } catch {
    return "unknown";
  }
}

function emptyAuthSnapshot(onMoodle = false, loginLikePage = false): AuthSnapshot {
  return {
    authenticated: false,
    onMoodle,
    loginLikePage,
    hasLogoutLink: false,
    hasUserMenu: false,
    hasSesskey: false,
    courseLinkCount: 0,
  };
}

function isTransientNavigationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /execution context was destroyed|cannot find context|frame was detached|most likely because of a navigation|navigation.*interrupted/i.test(message);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function authSnapshot(page: Page, site: string): Promise<AuthSnapshot> {
  if (page.isClosed()) return emptyAuthSnapshot();

  let current: URL;
  try {
    current = new URL(page.url());
  } catch {
    return emptyAuthSnapshot();
  }

  const expected = new URL(site);
  const onMoodle = current.hostname === expected.hostname;
  if (!onMoodle) {
    // Do not inspect Microsoft/UCL identity-provider DOM. We only need to know
    // when a page has returned to Moodle after the user finishes interactive SSO.
    return emptyAuthSnapshot(false, false);
  }

  const loginLikePage = current.pathname.startsWith("/login/") || current.pathname.includes("/auth/");

  const dom = await page.evaluate(() => {
    const bodyClass = document.body?.className ?? "";
    const courseLinks = document.querySelectorAll('a[href*="/course/view.php?id="]').length;
    const logoutLink = Boolean(document.querySelector('a[href*="/login/logout.php"]'));
    const userMenu = Boolean(
      document.querySelector('[data-region="user-menu"], .usermenu, [aria-label*="user" i][aria-haspopup="true"]'),
    );

    const maybeM = (window as unknown as {
      M?: { cfg?: { sesskey?: string | null; userid?: string | number | null } };
    }).M;

    return {
      notLoggedInClass: bodyClass.split(/\s+/).includes("notloggedin"),
      courseLinks,
      logoutLink,
      userMenu,
      hasSesskey: typeof maybeM?.cfg?.sesskey === "string" && maybeM.cfg.sesskey.length > 0,
      hasUserId: maybeM?.cfg?.userid !== undefined && maybeM.cfg.userid !== null,
    };
  });

  const authenticated = !loginLikePage && !dom.notLoggedInClass && (
    dom.logoutLink || dom.userMenu || dom.hasUserId || dom.courseLinks > 0
  );

  return {
    authenticated,
    onMoodle,
    loginLikePage,
    hasLogoutLink: dom.logoutLink,
    hasUserMenu: dom.userMenu,
    hasSesskey: dom.hasSesskey,
    courseLinkCount: dom.courseLinks,
  };
}

async function waitForInteractiveLogin(context: BrowserContext, site: string): Promise<AuthenticatedPage> {
  const started = Date.now();
  let announced = false;

  while (Date.now() - started < LOGIN_TIMEOUT_MS) {
    // SSO may navigate the original page, replace it, or briefly create another tab.
    // Check all live pages and tolerate execution-context invalidation during those transitions.
    const pages = context.pages().filter((candidate) => !candidate.isClosed()).reverse();
    for (const candidate of pages) {
      try {
        const snapshot = await authSnapshot(candidate, site);
        if (snapshot.authenticated) return { page: candidate, snapshot };
      } catch (error) {
        if (!isTransientNavigationError(error)) throw error;
      }
    }

    if (!announced) {
      console.error("\nComplete UCL/Microsoft sign-in in the opened browser window.");
      console.error("The connector never asks for or stores your UCL password.");
      console.error("Waiting for Moodle to return to an authenticated page...\n");
      announced = true;
    }

    await delay(LOGIN_POLL_MS);
  }

  throw new Error("Timed out waiting for an authenticated UCL Moodle session. Re-run the command and complete SSO within 10 minutes.");
}

async function uniqueCourseLinks(page: Page, site: string): Promise<string[]> {
  const expected = new URL(site);
  const hrefs = await page.locator('a[href*="/course/view.php?id="]').evaluateAll((anchors) =>
    anchors.map((anchor) => (anchor as HTMLAnchorElement).href),
  );

  const seen = new Set<string>();
  for (const href of hrefs) {
    try {
      const url = new URL(href);
      if (url.hostname !== expected.hostname || url.pathname !== "/course/view.php") continue;
      const id = url.searchParams.get("id");
      if (!id || !/^\d+$/.test(id)) continue;
      seen.add(`${site}/course/view.php?id=${id}`);
    } catch {
      // Ignore malformed page links; the report must stay best-effort and non-secret.
    }
  }
  return [...seen];
}

async function probeFirstCourse(page: Page, courseUrl: string): Promise<CourseProbe> {
  try {
    await page.goto(courseUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    return await page.evaluate(() => {
      const sectionCount = document.querySelectorAll(
        "li.section, .course-section, [data-sectionid]",
      ).length;

      const activityAnchors = Array.from(
        document.querySelectorAll<HTMLAnchorElement>('a[href*="/mod/"]'),
      );
      const moduleTypes = new Set<string>();
      for (const anchor of activityAnchors) {
        try {
          const url = new URL(anchor.href);
          const match = url.pathname.match(/\/mod\/([^/]+)\//);
          if (match?.[1]) moduleTypes.add(match[1]);
        } catch {
          // Best-effort structural probe only.
        }
      }

      return {
        loaded: true,
        sectionCount,
        activityCount: activityAnchors.length,
        directPluginfileLinkCount: document.querySelectorAll('a[href*="/pluginfile.php/"]').length,
        moduleTypes: [...moduleTypes].sort(),
      };
    });
  } catch {
    return {
      loaded: false,
      sectionCount: 0,
      activityCount: 0,
      directPluginfileLinkCount: 0,
      moduleTypes: [],
    };
  }
}

async function probeRestEndpoint(context: BrowserContext, site: string): Promise<BrowserProbeReport["restEndpoint"]> {
  const url = siteUrl(site, "/webservice/rest/server.php?moodlewsrestformat=json&wsfunction=core_webservice_get_site_info");
  try {
    const response = await context.request.get(url, { timeout: 15_000, failOnStatusCode: false });
    const text = (await response.text()).slice(0, 8_000).toLowerCase();
    const responseClass = text.includes("invalidtoken") || text.includes("invalid token")
      ? "invalid-token"
      : text.includes("missingparam") || text.includes("missing parameter")
        ? "missing-parameter"
        : "other";

    return {
      status: response.status(),
      contentType: response.headers()["content-type"] ?? null,
      responseClass,
    };
  } catch {
    return {
      status: null,
      contentType: null,
      responseClass: "unreachable",
    };
  }
}

async function saveReusableMoodleState(
  context: BrowserContext,
  site: string,
  storageStatePath: string,
): Promise<void> {
  const target = new URL(site);
  const fullState = await context.storageState();
  const cookies = fullState.cookies.filter((cookie) => cookieAppliesToHost(cookie.domain, target.hostname));
  const origins = fullState.origins.filter((origin) => origin.origin === target.origin);

  if (cookies.length === 0) {
    throw new Error("Authenticated Moodle session did not expose any Moodle-applicable cookies to persist.");
  }

  await fs.writeFile(
    storageStatePath,
    `${JSON.stringify({ cookies, origins }, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
}

async function main(): Promise<void> {
  const site = normalizeSite(env("UCL_MOODLE_URL") ?? DEFAULT_SITE);
  const channel = env("UCL_MOODLE_BROWSER_CHANNEL") ?? resolveBrowser(env("STUDY_CONNECTOR_BROWSER"));
  const profileDirectory = path.resolve(env("UCL_MOODLE_BROWSER_PROFILE") ?? dataPath("moodle-browser-profile"));
  const storageStatePath = browserStorageStatePath(profileDirectory);
  const reportPath = dataPath("moodle-browser-report.json");
  const dashboardUrl = siteUrl(site, "/my/courses.php");

  await fs.mkdir(profileDirectory, { recursive: true });
  await fs.mkdir(path.dirname(reportPath), { recursive: true });

  console.error(`Opening ${site} in a dedicated local ${channel} profile.`);
  console.error(`Session state stays under: ${profileDirectory}`);
  console.error("Do not upload/share that directory; it contains browser authentication state.\n");

  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profileDirectory, {
      ...launchTarget(channel),
      headless: false,
      viewport: null,
    });

    const initialPage = context.pages()[0] ?? await context.newPage();
    await initialPage.goto(dashboardUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });

    const { page, snapshot: auth } = await waitForInteractiveLogin(context, site);
    await page.goto(dashboardUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });

    const authenticated = await authSnapshot(page, site);
    if (!authenticated.authenticated) {
      throw new Error("Moodle session looked authenticated but /my/courses.php did not confirm it.");
    }

    const courses = await uniqueCourseLinks(page, site);
    const sampleCourseProbe = courses[0] ? await probeFirstCourse(page, courses[0]) : undefined;
    const restEndpoint = await probeRestEndpoint(context, site);

    // Return to a generic dashboard before saving state or reading any report-visible title/path.
    // This prevents a sampled course name or ID from leaking into the shareable report.
    await page.goto(dashboardUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });

    const finalAuth = await authSnapshot(page, site);
    if (!finalAuth.authenticated || !finalAuth.hasSesskey) {
      throw new Error("Moodle session was no longer authenticated when preparing reusable local state.");
    }

    await saveReusableMoodleState(context, site, storageStatePath);

    const report: BrowserProbeReport = {
      generatedAt: new Date().toISOString(),
      site,
      browserChannel: channel,
      profileDirectory: path.relative(process.cwd(), profileDirectory) || ".",
      authenticated: true,
      finalPath: safeFinalPath(page.url()),
      pageTitle: await page.title(),
      hasMoodleSesskey: auth.hasSesskey || authenticated.hasSesskey || finalAuth.hasSesskey,
      detectedCourseCount: courses.length,
      ...(sampleCourseProbe ? { sampleCourseProbe } : {}),
      restEndpoint,
      notes: [
        "Report intentionally omits cookies, sesskey values, usernames, course titles, course IDs and document contents.",
        "The browser profile and reusable Moodle auth-state file are sensitive local authentication state and are gitignored.",
        "The reusable auth-state file is restricted to cookies/storage applicable to the configured Moodle site; Microsoft identity-provider state is not copied into it.",
        "A successful browser probe does not imply Moodle Web Services/mobile-token support.",
      ],
    };

    await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log(JSON.stringify(report, null, 2));
    console.error(`\nSanitized report written to ${reportPath}`);
    console.error("Reusable Moodle browser auth state saved locally for headless connector runs.");
    console.error("You can share the report contents for debugging; do not share the browser profile or auth-state file.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/channel|executable|browser/i.test(message)) {
      console.error(`Browser launch failed using channel '${channel}'.`);
      console.error("The connector uses an installed Edge, Chrome, Brave or Chromium. Choose one with STUDY_CONNECTOR_BROWSER (edge, chrome, brave, chromium or a full path).");
    }
    throw error;
  } finally {
    await context?.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\nMoodle browser auth probe failed: ${message}`);
  process.exitCode = 1;
});
