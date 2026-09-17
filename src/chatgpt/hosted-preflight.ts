import fs from "node:fs";

import { chromium, type Browser } from "playwright-core";

import { loadConfig } from "../config.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";
import { unionStorageStatePath } from "../union/browser-state.js";

const REQUIRE_PRIVATE_STATE = "--require-private-state";
const LAUNCH_BROWSER = "--launch-browser";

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

async function headedBrowserLaunch(channel: string): Promise<boolean> {
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ channel, headless: false });
    const page = await browser.newPage();
    await page.setContent("<!doctype html><title>hosted-preflight</title><p>ok</p>");
    return await page.title() === "hosted-preflight";
  } catch {
    return false;
  } finally {
    await browser?.close();
  }
}

async function main(): Promise<void> {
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
      moodleChannel: config.moodle.browserChannel,
      moodleHeadless: config.moodle.browserHeadless,
      unionChannel: config.union.channel,
      unionHeadless: config.union.headless,
      headedLaunchSucceeded,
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
  if (!checks.browser.executablePresent) failures.push("Playwright Chromium executable is missing.");
  if (launchBrowser && !checks.browser.headedLaunchSucceeded) {
    failures.push("Headed Playwright Chromium did not launch successfully.");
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

  if (failures.length > 0) {
    for (const failure of failures) console.error(`Hosted preflight: ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Hosted preflight failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
  process.exitCode = 1;
});
