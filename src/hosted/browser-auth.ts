import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { browserProxyOptions } from "../browser/proxy.js";
import type { HostedBrowserState } from "./state-store.js";
import type { SigninProvider } from "./signin-token.js";
import { launchTarget } from "../browser/select.js";

export type HostedSites = {
  moodle: string;
  union: string;
};

/**
 * Hosts a hosted sign-in browser may load. Everything else is aborted, so a
 * sign-in link cannot be used as a general-purpose remote browser.
 */
export const SIGNIN_ALLOWED_HOST_SUFFIXES = [
  "ucl.ac.uk",
  "studentsunionucl.org",
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
  "aadcdn.msftauth.net",
  "aadcdn.msauth.net",
  "msauth.net",
  "msftauth.net",
  "msauthimages.net",
  "microsoftazuread-sso.com",
  "challenges.cloudflare.com",
] as const;

export function signinHostAllowed(urlValue: string): boolean {
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    return false;
  }
  if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:") return true;
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return SIGNIN_ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/** Cookie hosts owned by one provider (Microsoft cookies are shared and kept). */
export function providerCookieHosts(provider: SigninProvider, sites: HostedSites): string[] {
  return [new URL(provider === "moodle" ? sites.moodle : sites.union).hostname];
}

export function providerStartUrl(provider: SigninProvider, sites: HostedSites): string {
  return provider === "moodle"
    ? new URL("/my/courses.php", `${sites.moodle}/`).toString()
    : new URL("/user/login-options?destination=home", `${sites.union}/`).toString();
}

export async function launchHostedBrowser(channel: string): Promise<Browser> {
  return chromium.launch({
    ...launchTarget(channel),
    // Hosted Linux runs headed Chromium inside Xvfb: UCL Moodle sits behind a
    // Cloudflare bot check that rejects headless browsers and plain HTTP.
    // UCL_HOSTED_BROWSER_HEADLESS=1 exists only for secret-free local smoke
    // tests on a desktop, where a headed window would pop up.
    headless: process.env.UCL_HOSTED_BROWSER_HEADLESS === "1",
    args: ["--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check"],
    ...browserProxyOptions(),
  });
}

/**
 * The hosted browser has no Windows Hello, phone or security key, and
 * Chromium's native passkey dialog is drawn outside the page, where the remote
 * sign-in view can neither show nor dismiss it. Hide WebAuthn entirely so
 * Microsoft offers its other methods (Authenticator approval, password).
 */
export const DISABLE_WEBAUTHN_SCRIPT = `(() => {
  try { Object.defineProperty(window, "PublicKeyCredential", { value: undefined, configurable: true }); } catch {}
  const creds = navigator.credentials;
  if (creds) {
    const refuse = () => Promise.reject(new DOMException("Passkeys are not available in this browser.", "NotAllowedError"));
    try { creds.get = refuse; creds.create = refuse; } catch {}
  }
})();`;

export async function newStateContext(
  browser: Browser,
  state: HostedBrowserState,
  options: { viewport?: { width: number; height: number } } = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({
    storageState: state,
    viewport: options.viewport ?? { width: 1280, height: 900 },
    locale: "en-GB",
    timezoneId: "Europe/London",
    ...browserProxyOptions(),
  });
  await context.addInitScript(DISABLE_WEBAUTHN_SCRIPT);
  return context;
}

export async function moodleAuthenticated(page: Page, moodleSite: string): Promise<boolean> {
  if (page.isClosed()) return false;
  let current: URL;
  try {
    current = new URL(page.url());
  } catch {
    return false;
  }
  if (current.hostname !== new URL(moodleSite).hostname || current.pathname.startsWith("/login/")) return false;
  try {
    return await page.evaluate(() => {
      const maybeM = (window as unknown as { M?: { cfg?: { sesskey?: string | null } } }).M;
      const notLoggedIn = (document.body?.className ?? "").split(/\s+/).includes("notloggedin");
      return !notLoggedIn && typeof maybeM?.cfg?.sesskey === "string" && maybeM.cfg.sesskey.length > 0;
    });
  } catch {
    return false;
  }
}

export async function unionAuthenticated(page: Page, unionSite: string): Promise<boolean> {
  if (page.isClosed()) return false;
  let current: URL;
  try {
    current = new URL(page.url());
  } catch {
    return false;
  }
  const site = new URL(unionSite).hostname;
  if (current.hostname !== site && current.hostname !== `www.${site}`) return false;
  if (
    current.pathname.startsWith("/user/login")
    || current.pathname.includes("/login-options")
    || current.pathname.startsWith("/saml")
    || current.pathname.startsWith("/simplesaml")
  ) return false;
  try {
    return await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a"));
      const bodyClass = document.body?.className ?? "";
      return anchors.some((anchor) => /\/user\/logout(?:$|[/?#])/i.test(anchor.href))
        || anchors.some((anchor) => /my\s+account/i.test(anchor.textContent ?? ""))
        || bodyClass.split(/\s+/).some((value) => /user-logged-in|logged-in/i.test(value));
    });
  } catch {
    return false;
  }
}

export async function providerAuthenticated(provider: SigninProvider, page: Page, sites: HostedSites): Promise<boolean> {
  return provider === "moodle" ? moodleAuthenticated(page, sites.moodle) : unionAuthenticated(page, sites.union);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Try to renew a provider session without user interaction, using whatever
 * identity-provider cookies the hosted state already holds. This is ordinary
 * SSO in a real browser: no password or MFA value is ever replayed.
 * Returns the refreshed state, or null if the user has to sign in.
 */
export async function silentRefresh(
  provider: SigninProvider,
  state: HostedBrowserState,
  sites: HostedSites,
  channel: string,
  timeoutMs = 45_000,
): Promise<HostedBrowserState | null> {
  const browser = await launchHostedBrowser(channel);
  try {
    const context = await newStateContext(browser, state);
    await context.route("**/*", (route) => (
      signinHostAllowed(route.request().url()) ? route.continue() : route.abort()
    ));
    const page = await context.newPage();
    await page.goto(providerStartUrl(provider, sites), { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);

    if (provider === "union") {
      const ucl = page.getByRole("link", { name: /log\s*in with ucl/i }).or(page.getByRole("button", { name: /log\s*in with ucl/i }));
      if (await ucl.count().catch(() => 0)) await ucl.first().click({ timeout: 10_000 }).catch(() => undefined);
    }

    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      for (const candidate of context.pages()) {
        if (await providerAuthenticated(provider, candidate, sites)) {
          return await context.storageState() as HostedBrowserState;
        }
      }
      await delay(1_500);
    }
    return null;
  } finally {
    await browser.close().catch(() => undefined);
  }
}
