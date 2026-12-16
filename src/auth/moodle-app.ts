/**
 * Sign in to Moodle the way the official Moodle app does and keep the
 * resulting Moodle app (mobile web service) token for the connector.
 *
 *   npm run auth:moodle-app                 headed browser, normal SSO
 *   npm run auth:moodle-app -- --paste      read a token or app link (moodlemobile://token=...) from stdin
 *   npm run auth:moodle-app -- --status     check the saved token
 *   npm run auth:moodle-app -- --forget     delete the saved token file
 *
 * The browser uses a fresh temporary profile that is deleted afterwards. The
 * connector never sees the password. The token is written to the gitignored
 * token file (UCL_MOODLE_APP_TOKEN_FILE, default .local/moodle-app-token.json)
 * and is never printed.
 */
import "../load-settings.js";

import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { chromium } from "playwright-core";

import { loadConfig, moodleAppTokenFile, type MoodleAppTokenFile } from "../config.js";
import { MoodleWsClient, WS_USER_AGENT } from "../moodle/ws-client.js";
import { appLaunchUrl, isAppLaunchLink, parseLaunchValue, signatureMatches } from "./moodle-app-token-parse.js";
import { launchTarget } from "../browser/select.js";

const LOGIN_TIMEOUT_MS = 5 * 60_000;

async function publicConfig(siteUrl: string): Promise<{ wwwroot?: string; launchurl?: string } | undefined> {
  try {
    const response = await fetch(`${siteUrl}/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": WS_USER_AGENT },
      body: JSON.stringify([{ index: 0, methodname: "tool_mobile_get_public_config", args: {} }]),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return undefined;
    const json = (await response.json()) as Array<{ error: boolean; data?: { wwwroot?: string; launchurl?: string } }>;
    return json?.[0]?.error === false ? json[0].data : undefined;
  } catch {
    return undefined;
  }
}

async function browserToken(siteUrl: string, channel: string): Promise<{ token: string; privateToken?: string }> {
  const site = (await publicConfig(siteUrl)) ?? {};
  const passport = randomBytes(8).toString("hex");
  const launch = appLaunchUrl(siteUrl, passport, site.launchurl);
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "ucl-moodle-app-login-"));
  let redirect: string | undefined;
  // Sites with their own branded app set forcedurlscheme, so the scheme is not always moodlemobile://.
  const catchRedirect = (value: string | null | undefined): void => {
    if (!redirect && value && isAppLaunchLink(value)) redirect = value.trim();
  };
  const context = await chromium.launchPersistentContext(profile, { ...launchTarget(channel), headless: false, viewport: null });
  try {
    let closed = false;
    context.on("close", () => { closed = true; });
    context.on("response", (response) => catchRedirect(response.headers()["location"]));
    context.on("request", (request) => catchRedirect(request.url()));
    context.on("requestfailed", (request) => catchRedirect(request.url()));
    const page = context.pages()[0] ?? (await context.newPage());
    console.error(`A browser window is opening at ${siteUrl}. Sign in there as you normally would.`);
    page.goto(launch).catch(() => {
      // The final redirect to the app's URL scheme aborts navigation; that is the success case.
    });
    const deadline = Date.now() + LOGIN_TIMEOUT_MS;
    while (!redirect && !closed && Date.now() < deadline) {
      for (const p of context.pages()) {
        const hrefs = await p
          .evaluate(() => Array.from(document.querySelectorAll('a[href*="://token="]'), (a) => a.getAttribute("href") ?? ""))
          .catch(() => [] as string[]);
        for (const href of hrefs) catchRedirect(href);
      }
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
    if (!redirect) throw new Error(closed ? "The sign-in window was closed before sign-in finished." : "Timed out waiting for sign-in.");
  } finally {
    await context.close().catch(() => {});
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  const parsed = parseLaunchValue(redirect);
  const wwwroot = (site.wwwroot ?? siteUrl).replace(/\/+$/, "");
  if ("signature" in parsed && !signatureMatches(parsed.signature, wwwroot, passport)) {
    throw new Error("The sign-in answer did not match this sign-in request, so it was discarded.");
  }
  return "privateToken" in parsed && parsed.privateToken ? { token: parsed.token, privateToken: parsed.privateToken } : { token: parsed.token };
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function verify(siteUrl: string, token: string): Promise<{ sitename: string; fullname: string; userid: number }> {
  return new MoodleWsClient({ siteUrl, token }).call("core_webservice_get_site_info");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const config = loadConfig();
  const siteUrl = config.moodle.siteUrl;
  const file = moodleAppTokenFile();

  if (args.includes("--forget")) {
    await fs.rm(file, { force: true });
    console.error(`Deleted ${file}. To also cancel the token on Moodle, reset "Moodle mobile web service" under Preferences → Security keys.`);
    return;
  }
  if (args.includes("--status")) {
    if (!config.moodle.token) {
      console.error("No Moodle app token configured. Run `unicosm signin moodle`.");
      process.exitCode = 1;
      return;
    }
    const info = await verify(siteUrl, config.moodle.token);
    console.error(`Moodle app token works for ${info.sitename} (${config.moodle.tokenSource}).`);
    return;
  }

  const tokens = args.includes("--paste") ? parseLaunchValue(await readStdin()) : await browserToken(siteUrl, config.moodle.browserChannel);
  const info = await verify(siteUrl, tokens.token);
  const privateToken = (tokens as { privateToken?: string }).privateToken;
  const saved: MoodleAppTokenFile = {
    version: 1,
    siteUrl,
    token: tokens.token,
    ...(privateToken ? { privateToken } : {}),
    obtainedAt: new Date().toISOString(),
  };
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(saved, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  console.error(`Signed in to ${info.sitename}. Moodle app token saved to ${file} (gitignored; never commit it).`);
}

main().catch((error: unknown) => {
  console.error(`Moodle app sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
