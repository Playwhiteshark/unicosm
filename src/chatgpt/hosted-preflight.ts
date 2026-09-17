import fs from "node:fs";

import { chromium } from "playwright-core";

import { loadConfig } from "../config.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";
import { unionStorageStatePath } from "../union/browser-state.js";

const REQUIRE_PRIVATE_STATE = "--require-private-state";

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

function main(): void {
  const requirePrivateState = process.argv.includes(REQUIRE_PRIVATE_STATE);
  const config = loadConfig();
  const browserExecutable = chromium.executablePath();
  const moodleState = browserStorageStatePath(config.moodle.browserProfile);
  const unionState = unionStorageStatePath(config.union.profileDirectory);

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

main();
