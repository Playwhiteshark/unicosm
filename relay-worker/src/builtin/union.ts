import { anchors, htmlToText, mainRegion, pageTitle } from "./html.js";
import type { WorkerProfile } from "./profiles.js";
import type { PendingUnion, StudentVault, UnionSignin } from "./vault.js";

/**
 * Students' Union account reading without a browser. The union site signs in
 * through the university's own sign-in (UCL: Microsoft Entra, OAuth code in the
 * return address). The Worker starts that sign-in so it holds the session the
 * code belongs to; the student signs in on their own device and pastes the
 * address they land on; the Worker then completes the return step and keeps
 * the resulting site cookies. Afterwards pages are plain requests with them.
 */

const UA = "Unicosm/0.1 (personal study assistant)";
const MAX_TEXT = 40_000;
const LOGIN_PATHS = /^\/(user\/login|login-options|saml|simplesaml)/;

export const UNION_SECTIONS: Record<string, string[]> = {
  memberships: ["memberships"],
  bookings: ["bookings"],
  tickets: ["tickets"],
  orders: ["orders"],
  courses: ["courses & training", "courses"],
  submissions: ["submissions"],
  elections: ["elections"],
  saved: ["saved"],
};

type Jar = Record<string, string>;

function absorbCookies(jar: Jar, headers: Headers): { expires?: string } {
  let expires: string | undefined;
  const list = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const raw of list) {
    const [pair, ...attrs] = raw.split(";");
    const eq = pair!.indexOf("=");
    if (eq < 1) continue;
    const name = pair!.slice(0, eq).trim();
    const value = pair!.slice(eq + 1).trim();
    const maxAge = attrs.map((a) => a.trim()).find((a) => /^max-age=/i.test(a));
    if (value === "" || value === "deleted" || maxAge === "Max-Age=0" || /^max-age=0$/i.test(maxAge ?? "")) {
      delete jar[name];
      continue;
    }
    jar[name] = value;
    if (/^S?SESS/.test(name) && maxAge) {
      const seconds = Number(maxAge.split("=")[1]);
      if (seconds > 0) expires = new Date(Date.now() + seconds * 1000).toISOString();
    }
  }
  return expires ? { expires } : {};
}

const cookieHeader = (jar: Jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");

interface Fetched { url: string; status: number; html: string; expires?: string }

/** GET with manual redirects on the union host and its sign-in callback, collecting cookies. */
async function get(site: string, start: string, jar: Jar, maxHops = 6): Promise<Fetched> {
  const host = new URL(site).host;
  let url = start;
  let expires: string | undefined;
  for (let hop = 0; hop <= maxHops; hop++) {
    const response = await fetch(url, { redirect: "manual", headers: { "User-Agent": UA, Accept: "text/html", Cookie: cookieHeader(jar) }, signal: AbortSignal.timeout(20_000) });
    expires = absorbCookies(jar, response.headers).expires ?? expires;
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      const next = new URL(location, url);
      if (next.host !== host) return { url: next.toString(), status: response.status, html: "", ...(expires ? { expires } : {}) };
      url = next.toString();
      continue;
    }
    return { url, status: response.status, html: await response.text(), ...(expires ? { expires } : {}) };
  }
  throw new Error("The union site redirected too many times.");
}

function signedIn(site: string, page: Fetched): boolean {
  const url = new URL(page.url);
  if (url.host !== new URL(site).host || LOGIN_PATHS.test(url.pathname)) return false;
  const body = /<body\b[^>]*class=["']([^"']*)["']/i.exec(page.html)?.[1] ?? "";
  if (/(^|\s)(user-logged-in|logged-in)(\s|$)/.test(body)) return true;
  // Menus can carry "My account" and "Log out" links for everyone (UCL's footer
  // does), so those only count when the page offers no way to log in.
  const links = anchors(page.html, page.url);
  const offersLogin = links.some((a) => /^(log\s*in|sign\s*in|login)\b/i.test(a.text) || LOGIN_PATHS.test(new URL(a.href).pathname));
  return !offersLogin && links.some((a) => /\/user\/logout|\/logout\b/i.test(new URL(a.href).pathname));
}

/** The site's own status or error message on a page (Drupal's "messages" area), for sign-in errors. */
function siteMessage(html: string): string | undefined {
  const block = /<div[^>]+(?:role=["']alert["']|class=["'][^"']*\bmessages?\b[^"']*["'])[^>]*>([\s\S]{0,1500}?)<\/div>/i.exec(html)?.[1];
  const text = block ? htmlToText(block).replace(/\s+/g, " ").trim() : "";
  return text ? text.slice(0, 200) : undefined;
}

/** Step 1: start the university sign-in from the Worker; returns the address the student opens. */
export async function startUnionSignin(profile: WorkerProfile): Promise<{ pending: PendingUnion; authorizeUrl: string }> {
  const site = profile.unionUrl!.replace(/\/+$/, "");
  const jar: Jar = {};
  let startPath = profile.unionSigninPath;
  if (!startPath) {
    const login = await get(site, `${site}/user/login`, jar);
    const link = anchors(login.html, login.url).find((a) => new URL(a.href).host === new URL(site).host && /log\s*in\s*(via|with)|sign\s*in\s*(via|with)|single sign|university/i.test(a.text));
    if (!link) throw new Error("Could not find the union site's university sign-in button. Set unionSigninPath in the profile.");
    startPath = new URL(link.href).pathname;
  }
  const response = await fetch(`${site}${startPath}`, { redirect: "manual", headers: { "User-Agent": UA, Cookie: cookieHeader(jar) } });
  absorbCookies(jar, response.headers);
  const location = response.headers.get("location");
  await response.body?.cancel();
  if (!location) throw new Error(`The union site's sign-in start answered HTTP ${response.status} without a redirect.`);
  const authorize = new URL(location, site);
  // The union's own page would use up a code that arrives in the query (and
  // then redirect away, so the student never sees it). Asking for the result
  // after "#" keeps it out of the union's server and in the address the
  // student copies; the Worker sends it to the union's return address itself.
  const callbackUrl = authorize.searchParams.get("redirect_uri") ?? undefined;
  if (authorize.searchParams.get("response_type") === "code" && callbackUrl) authorize.searchParams.set("response_mode", "fragment");
  return { pending: { siteUrl: site, cookies: jar, expiresAt: Date.now() + 15 * 60_000, ...(callbackUrl ? { callbackUrl } : {}) }, authorizeUrl: authorize.toString() };
}

/** Step 2: finish with the address the student landed on after signing in. */
export async function finishUnionSignin(pending: PendingUnion, pasted: string): Promise<UnionSignin> {
  let landed: URL;
  try {
    landed = new URL(pasted.trim());
  } catch {
    throw new Error("That isn't a web address. Copy the whole address from the browser's address bar.");
  }
  const site = new URL(pending.siteUrl);
  if (landed.host !== site.host) throw new Error(`That address is on ${landed.host}, not ${site.host}. Copy the address of the union page you land on after signing in.`);
  const fromFragment = new URLSearchParams(landed.hash.replace(/^#/, ""));
  if (fromFragment.get("error")) throw new Error(`The university sign-in didn't finish: ${fromFragment.get("error_description")?.split(/[.\n]/)[0] ?? fromFragment.get("error")}. Start again.`);
  let callback: URL;
  if (fromFragment.get("code")) {
    callback = new URL(pending.callbackUrl ?? `${pending.siteUrl}${landed.pathname}`);
    for (const [key, value] of fromFragment) callback.searchParams.set(key, value);
  } else if (landed.searchParams.get("code")) {
    callback = landed;
  } else {
    throw new Error("That address has no sign-in code in it (it should end with a long #code=… part). This happens when the union site's own Log in button is tapped after landing, or the page is reloaded. Start again, and copy the address as soon as the union page appears.");
  }
  if (callback.host !== site.host) throw new Error("The sign-in's return address isn't on the union site.");
  const jar = { ...pending.cookies };
  const page = await get(pending.siteUrl, callback.toString(), jar);
  const home = signedIn(pending.siteUrl, page) ? page : await get(pending.siteUrl, `${pending.siteUrl}/`, jar);
  if (!signedIn(pending.siteUrl, home)) {
    const said = siteMessage(page.html) ?? siteMessage(home.html);
    throw new Error(`The union site did not accept that sign-in${said ? ` (it said: "${said}")` : ""}. Sign-in codes work once and only for a few minutes: start again and paste the new address straight away.`);
  }
  const now = new Date().toISOString();
  return { siteUrl: pending.siteUrl, cookies: jar, obtainedAt: now, lastCheckedAt: now, ...(page.expires ?? home.expires ? { cookieExpiresAt: (page.expires ?? home.expires)! } : {}) };
}

export type UnionOutcome = { ok: true; text: string; signin: UnionSignin } | { ok: false; error: string; signin?: UnionSignin; expired?: boolean };

async function account(signin: UnionSignin): Promise<{ page: Fetched; jar: Jar; expires?: string } | { expired: true; jar: Jar }> {
  const jar = { ...signin.cookies };
  const home = await get(signin.siteUrl, `${signin.siteUrl}/`, jar);
  if (!signedIn(signin.siteUrl, home)) return { expired: true, jar };
  const link = anchors(home.html, home.url).find((a) => /^my\s+account$/i.test(a.text) && new URL(a.href).host === new URL(signin.siteUrl).host);
  const page = link ? await get(signin.siteUrl, link.href, jar) : home;
  const expires = page.expires ?? home.expires;
  return { page, jar, ...(expires ? { expires } : {}) };
}

function refreshed(signin: UnionSignin, jar: Jar, expires?: string): UnionSignin {
  return { ...signin, cookies: jar, lastCheckedAt: new Date().toISOString(), ...(expires ? { cookieExpiresAt: expires } : {}) };
}

function bounded(html: string): { text: string; truncated: boolean } {
  const text = htmlToText(mainRegion(html));
  return text.length > MAX_TEXT ? { text: `${text.slice(0, MAX_TEXT)}\n[truncated]`, truncated: true } : { text, truncated: false };
}

const accountPath = (url: string) => new URL(url).pathname.replace(/\/\d+(?=\/|$)/g, "/:id");

export async function runUnionTool(signin: UnionSignin, tool: string, args: Record<string, unknown>): Promise<UnionOutcome> {
  const opened = await account(signin);
  if ("expired" in opened) return { ok: false, expired: true, error: "The Students' Union sign-in has ended." };
  const next = refreshed(signin, opened.jar, opened.expires);
  if (tool === "union_status") {
    return { ok: true, signin: next, text: JSON.stringify({ transport: "worker-session", site: signin.siteUrl, authenticated: true, accountPath: accountPath(opened.page.url), signedInSince: signin.obtainedAt, ...(next.cookieExpiresAt ? { siteSessionEnds: next.cookieExpiresAt } : {}) }, null, 2) };
  }
  if (tool === "union_account_overview") {
    return { ok: true, signin: next, text: JSON.stringify({ site: signin.siteUrl, authenticated: true, accountPath: accountPath(opened.page.url), title: pageTitle(opened.page.html), ...bounded(opened.page.html) }, null, 2) };
  }
  if (tool === "union_account_section") {
    const section = String(args.section ?? "");
    const labels = UNION_SECTIONS[section];
    if (!labels) return { ok: false, signin: next, error: `Unknown section ${section}.` };
    const target = anchors(opened.page.html, opened.page.url).find((a) => labels.includes(a.text.toLowerCase()) && new URL(a.href).host === new URL(signin.siteUrl).host);
    if (!target) return { ok: false, signin: next, error: `The union account page has no '${section}' link.` };
    const page = await get(signin.siteUrl, target.href, opened.jar);
    if (!signedIn(signin.siteUrl, page)) return { ok: false, expired: true, error: "The Students' Union sign-in has ended." };
    return { ok: true, signin: refreshed(next, opened.jar, page.expires), text: JSON.stringify({ site: signin.siteUrl, authenticated: true, section, accountPath: accountPath(page.url), ...bounded(page.html), note: "Private account content from the student's own union account; prefer it over public listings." }, null, 2) };
  }
  return { ok: false, signin: next, error: `${tool} is not handled by the Worker.` };
}

/** Daily visit that keeps the site session in use and records whether it still works. */
export async function keepUnionAlive(vault: DurableObjectStub<StudentVault>, signin: UnionSignin): Promise<void> {
  const jar = { ...signin.cookies };
  try {
    const home = await get(signin.siteUrl, `${signin.siteUrl}/`, jar);
    if (signedIn(signin.siteUrl, home)) await vault.setValue("union", refreshed(signin, jar, home.expires));
    else await vault.setValue("union", { ...signin, lastCheckedAt: new Date().toISOString(), invalidSince: new Date().toISOString() });
  } catch {
    // network trouble: try again tomorrow
  }
}
