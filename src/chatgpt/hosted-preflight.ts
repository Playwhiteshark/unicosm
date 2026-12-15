import fs from "node:fs";

import { chromium, type Browser } from "playwright-core";

import { loadConfig } from "../config.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";
import { unionStorageStatePath } from "../union/browser-state.js";
import { launchTarget } from "../browser/select.js";

const REQUIRE_PRIVATE_STATE = "--require-private-state";
const LAUNCH_BROWSER = "--launch-browser";
const BROWSER_LAUNCH_TIMEOUT_MS = 20_000;
const BROWSER_ACTION_TIMEOUT_MS = 10_000;
const BROWSER_CLOSE_TIMEOUT_MS = 3_000;

function exists(pathValue: string): boolean {
  try {
    return fs.existsSync(pathValue);
  } catch {
    return false;
  }
}

function writableDirectory(pathValue: string): boolean {
  try {
    fs.mkdirSync(pathValue, { recursive: true, mode: 0o700 });
    fs.accessSync(pathValue, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function relayConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["UCL_RELAY_WS_URL", "UCL_RELAY_ACCOUNT_ID", "UCL_RELAY_DEVICE_TOKEN"]
    .every((name) => Boolean(env[name]?.trim()));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms.`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function headedBrowserLaunch(channel: string): Promise<boolean> {
  let browser: Browser | undefined;
  try {
    console.error(`Hosted preflight: launching Playwright browser channel '${channel}' in headed mode.`);
    browser = await chromium.launch({
      ...launchTarget(channel),
      headless: false,
      timeout: BROWSER_LAUNCH_TIMEOUT_MS,
    });
    console.error("Hosted preflight: browser launched; creating page.");
    const page = await withTimeout(browser.newPage(), BROWSER_ACTION_TIMEOUT_MS, "Browser page creation");
    await withTimeout(
      page.setContent("<!doctype html><title>hosted-preflight</title><p>ok</p>"),
      BROWSER_ACTION_TIMEOUT_MS,
      "Browser page load",
    );
    const title = await withTimeout(page.title(), BROWSER_ACTION_TIMEOUT_MS, "Browser title read");
    console.error("Hosted preflight: browser page round-trip completed.");
    return title === "hosted-preflight";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Hosted preflight browser launch failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
    return false;
  } finally {
    if (browser) {
      console.error("Hosted preflight: closing browser.");
      await Promise.race([
        browser.close().catch(() => undefined),
        delay(BROWSER_CLOSE_TIMEOUT_MS),
      ]);
    }
  }
}

async function main(): Promise<number> {
  const requirePrivateState = process.argv.includes(REQUIRE_PRIVATE_STATE);
  const launchBrowser = process.argv.includes(LAUNCH_BROWSER);
  const config = loadConfig();
  const browserExecutable = chromium.executablePath();
  const moodleState = browserStorageStatePath(config.moodle.browserProfile);
  const unionState = unionStorageStatePath(config.union.profileDirectory);
  const headedLaunchSucceeded = launchBrowser
    ? await headedBrowserLaunch(config.moodle.browserChannel)
    : null;

  const checks = {
    runtime: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
    },
    browser: {
      executablePresent: exists(browserExecutable),
      bundledExecutable: browserExecutable,
      configuredMoodleChannel: config.moodle.browserChannel,
      moodleHeadless: config.moodle.browserHeadless,
      configuredUnionChannel: config.union.channel,
      unionHeadless: config.union.headless,
      headedConfiguredLaunchSucceeded: headedLaunchSucceeded,
    },
    privateState: {
      moodleStorageStatePresent: exists(moodleState),
      unionStorageStatePresent: exists(unionState),
    },
    storage: {
      documentCacheWritable: writableDirectory(config.documentCacheDirectory),
    },
    relay: {
      configured: relayConfigured(),
    },
  };

  console.log(JSON.stringify(checks, null, 2));

  const failures: string[] = [];
  if (!checks.browser.executablePresent) failures.push("Playwright bundled browser executable is missing.");
  if (launchBrowser && !checks.browser.headedConfiguredLaunchSucceeded) {
    failures.push("Configured headed Playwright browser did not launch successfully.");
  }
  if (!checks.storage.documentCacheWritable) failures.push("Document cache directory is not writable.");
  if (requirePrivateState && !checks.privateState.moodleStorageStatePresent) {
    failures.push("Moodle provider-scoped storage state is missing.");
  }
  if (requirePrivateState && !checks.privateState.unionStorageStatePresent) {
    failures.push("Students' Union provider-scoped storage state is missing.");
  }
  if (requirePrivateState && !checks.relay.configured) {
    failures.push("Relay configuration is incomplete.");
  }

  for (const failure of failures) console.error(`Hosted preflight: ${failure}`);
  return failures.length > 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
    // A failed browser shutdown must not leave CI or a deployment diagnostic hung.
    const forceExit = setTimeout(() => process.exit(code), 100);
    forceExit.unref();
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Hosted preflight failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
    process.exitCode = 1;
    const forceExit = setTimeout(() => process.exit(1), 100);
    forceExit.unref();
  });
