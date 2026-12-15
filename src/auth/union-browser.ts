import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { chromium, type BrowserContext, type Page } from "playwright-core";

import { cookieAppliesToHost, unionStorageStatePath } from "../union/browser-state.js";
import { launchTarget, resolveBrowser } from "../browser/select.js";
import { dataPath } from "../paths.js";

const DEFAULT_SITE = "https://studentsunionucl.org";
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const LOGIN_POLL_MS = 500;
const KNOWN_ACCOUNT_LABELS = [
  "my account",
  "tickets",
  "orders",
  "memberships",
  "elections",
  "posted ads",
  "self-definition",
  "volunteering",
  "edit",
] as const;

interface AuthSnapshot {
  authenticated: boolean;
  onUnion: boolean;
  loginLikePage: boolean;
  hasLogoutLink: boolean;
  hasMyAccountLink: boolean;
  loggedInBodyClass: boolean;
}

interface SurfaceLink {
  label: string;
  path: string;
}

interface UnionBrowserReport {
  generatedAt: string;
  site: string;
  browserChannel: string;
  profileDirectory: string;
  authenticated: true;
  accountPath: string;
  accountNavigation: SurfaceLink[];
  knownSections: string[];
  notes: string[];
}

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function normalizeSite(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error("Students' Union site URL must use HTTPS.");
  return url.toString().replace(/\/$/, "");
}

function sameUnionHost(urlValue: string, site: string): boolean {
  try {
    return new URL(urlValue).hostname === new URL(site).hostname;
  } catch {
    return false;
  }
}

function redactSameSitePath(urlValue: string, site: string): string {
  try {
    const url = new URL(urlValue, `${site}/`);
    if (url.hostname !== new URL(site).hostname) return "external";
    return url.pathname.replace(/\/\d+(?=\/|$)/g, "/:id");
  } catch {
    return "unknown";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function authSnapshot(page: Page, site: string): Promise<AuthSnapshot> {
  if (page.isClosed()) {
    return {
      authenticated: false,
      onUnion: false,
      loginLikePage: false,
      hasLogoutLink: false,
      hasMyAccountLink: false,
      loggedInBodyClass: false,
    };
  }

  if (!sameUnionHost(page.url(), site)) {
    // Do not inspect UCL/Microsoft identity-provider DOM. We only need to know
    // when interactive sign-in has returned to the Union website.
    return {
      authenticated: false,
      onUnion: false,
      loginLikePage: false,
      hasLogoutLink: false,
      hasMyAccountLink: false,
      loggedInBodyClass: false,
    };
  }

  const current = new URL(page.url());
  const loginLikePage = current.pathname.startsWith("/user/login")
    || current.pathname.includes("/login-options")
    || current.pathname.startsWith("/saml")
    || current.pathname.startsWith("/simplesaml");

  const dom = await page.evaluate(() => {
    const bodyClass = document.body?.className ?? "";
    const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a"));
    const hasLogoutLink = anchors.some((anchor) => /\/user\/logout(?:$|[/?#])/i.test(anchor.href));
    const hasMyAccountLink = anchors.some((anchor) => /my\s+account/i.test(anchor.textContent ?? ""));
    const loggedInBodyClass = bodyClass.split(/\s+/).some((value) => /user-logged-in|logged-in/i.test(value));
    return { hasLogoutLink, hasMyAccountLink, loggedInBodyClass };
  });

  return {
    authenticated: !loginLikePage && (dom.hasLogoutLink || dom.hasMyAccountLink || dom.loggedInBodyClass),
    onUnion: true,
    loginLikePage,
    ...dom,
  };
}

async function waitForInteractiveLogin(context: BrowserContext, site: string): Promise<Page> {
  const started = Date.now();
  let announced = false;

  while (Date.now() - started < LOGIN_TIMEOUT_MS) {
    const pages = context.pages().filter((candidate) => !candidate.isClosed()).reverse();
    for (const candidate of pages) {
      try {
        const snapshot = await authSnapshot(candidate, site);
        if (snapshot.authenticated) return candidate;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/execution context was destroyed|frame was detached|navigation/i.test(message)) throw error;
      }
    }

    if (!announced) {
      console.error("\nChoose 'Log in with UCL' and complete normal UCL sign-in in the opened browser window.");
      console.error("The connector never asks for or stores your UCL password.");
      console.error("Waiting for the browser to return to an authenticated Students' Union page...\n");
      announced = true;
    }

    await delay(LOGIN_POLL_MS);
  }

  throw new Error("Timed out waiting for an authenticated Students' Union UCL session. Re-run the command and complete UCL sign-in within 10 minutes.");
}

async function findMyAccountUrl(page: Page, site: string): Promise<string> {
  const href = await page.locator("a").evaluateAll((anchors) => {
    const match = anchors.find((anchor) => /my\s+account/i.test(anchor.textContent ?? ""));
    return match instanceof HTMLAnchorElement ? match.href : null;
  });

  if (typeof href !== "string" || !sameUnionHost(href, site)) {
    throw new Error("Authenticated Union page did not expose a same-site 'My account' link.");
  }
  return href;
}

async function discoverAccountSurface(page: Page, site: string): Promise<{
  accountPath: string;
  accountNavigation: SurfaceLink[];
  knownSections: string[];
}> {
  await page.goto(`${site}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const auth = await authSnapshot(page, site);
  if (!auth.authenticated) {
    throw new Error("Students' Union session expired before account discovery completed.");
  }

  const accountUrl = await findMyAccountUrl(page, site);
  await page.goto(accountUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const accountAuth = await authSnapshot(page, site);
  if (!accountAuth.authenticated) {
    throw new Error("Students' Union My account page did not remain authenticated.");
  }

  const navigation = await page.locator(
    "nav.tabs a, nav[aria-label*=account i] a, [role=tablist] a, .tabs a, .block-local-tasks-block a, .local-tasks a",
  ).evaluateAll((anchors) => anchors.map((anchor) => {
    const element = anchor as HTMLAnchorElement;
    return {
      label: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
      href: element.href,
    };
  }));

  const accountNavigation: SurfaceLink[] = [];
  const seen = new Set<string>();
  for (const item of navigation) {
    if (!item.label || !sameUnionHost(item.href, site)) continue;
    const pathValue = redactSameSitePath(item.href, site);
    const key = `${item.label.toLowerCase()}|${pathValue}`;
    if (seen.has(key)) continue;
    seen.add(key);
    accountNavigation.push({ label: item.label, path: pathValue });
  }

  const allAnchorLabels = (await page.locator("a").allTextContents())
    .map((label) => label.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
  const knownSections = KNOWN_ACCOUNT_LABELS
    .filter((known) => allAnchorLabels.some((label) => label === known || label.includes(known)))
    .map((value) => value === "my account" ? "My account" : value);

  return {
    accountPath: redactSameSitePath(page.url(), site),
    accountNavigation,
    knownSections,
  };
}

async function saveReusableUnionState(
  context: BrowserContext,
  site: string,
  storageStatePath: string,
): Promise<void> {
  const target = new URL(site);
  const fullState = await context.storageState();
  const cookies = fullState.cookies.filter((cookie) => cookieAppliesToHost(cookie.domain, target.hostname));
  const origins = fullState.origins.filter((origin) => origin.origin === target.origin);

  if (cookies.length === 0) {
    throw new Error("Authenticated Students' Union session did not expose any same-site cookies to persist.");
  }

  await fs.writeFile(
    storageStatePath,
    `${JSON.stringify({ cookies, origins }, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
}

async function main(): Promise<void> {
  const site = normalizeSite(env("UCL_UNION_URL") ?? DEFAULT_SITE);
  const channel = env("UCL_UNION_BROWSER_CHANNEL") ?? resolveBrowser(env("STUDY_CONNECTOR_BROWSER"));
  const profileDirectory = path.resolve(env("UCL_UNION_BROWSER_PROFILE") ?? dataPath("union-browser-profile"));
  const storageStatePath = unionStorageStatePath(profileDirectory);
  const reportPath = dataPath("union-browser-report.json");
  const loginUrl = new URL("/user/login-options?destination=home", `${site}/`).toString();

  await fs.mkdir(profileDirectory, { recursive: true });
  await fs.mkdir(path.dirname(reportPath), { recursive: true });

  console.error(`Opening ${site} in a dedicated local ${channel} profile.`);
  console.error(`Session state stays under: ${profileDirectory}`);
  console.error("Do not upload/share that directory; it contains authentication state.\n");

  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profileDirectory, {
      ...launchTarget(channel),
      headless: false,
      viewport: null,
    });

    const initialPage = context.pages()[0] ?? await context.newPage();
    await initialPage.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const page = await waitForInteractiveLogin(context, site);
    const surface = await discoverAccountSurface(page, site);
    await saveReusableUnionState(context, site, storageStatePath);

    const report: UnionBrowserReport = {
      generatedAt: new Date().toISOString(),
      site,
      browserChannel: channel,
      profileDirectory: path.relative(process.cwd(), profileDirectory) || ".",
      authenticated: true,
      ...surface,
      notes: [
        "Report intentionally omits cookies, usernames, names, UPI values, ticket/order details, memberships and account-page content.",
        "Only Students' Union UCL cookies/storage are copied into the reusable auth-state file; UCL/Microsoft identity-provider state is not copied.",
        "The browser profile and reusable auth-state file are sensitive local authentication state and are gitignored.",
        "The next integration step should use the discovered private account tabs rather than infer personal state from public listings.",
      ],
    };

    await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(JSON.stringify(report, null, 2));
    console.error(`\nSanitized report written to ${reportPath}`);
    console.error("Reusable Students' Union browser auth state saved locally.");
  } finally {
    await context?.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\nStudents' Union browser auth probe failed: ${message}`);
  process.exitCode = 1;
});
