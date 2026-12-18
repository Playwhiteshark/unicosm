/**
 * `unicosm status`: what is set up on this computer, without secrets.
 */
import "./load-settings.js";

import { execFileSync } from "node:child_process";
import fs from "node:fs";

import { bundledChromiumPath, describeBrowser, installedBrowsers } from "./browser/select.js";
import { loadConfig, OPTIONAL_PROVIDERS } from "./config.js";
import { configuredMode, RUN_MODE_SUMMARY } from "./modes/index.js";
import { dataDir, settingsFile } from "./paths.js";
import { loadProfile } from "./profiles.js";
import { readFeeds } from "./timetable/local.js";

export function hasCommand(command: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [command], { stdio: "ignore", timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}

export function statusLines(): string[] {
  const config = loadConfig();
  const mode = configuredMode();
  const browsers = installedBrowsers();
  const bundled = bundledChromiumPath();
  const yesNo = (value: boolean) => (value ? "yes" : "no");
  const lines = [
    `Data folder:         ${dataDir()}`,
    `Settings file:       ${settingsFile()}${fs.existsSync(settingsFile()) ? "" : " (not created yet; run: unicosm setup)"}`,
    `Way to run:          ${mode} - ${RUN_MODE_SUMMARY[mode]}`,
    `University:          ${config.profile.name} (profile ${config.profile.id})`,
    `Moodle site:         ${config.moodle.siteUrl}`,
    `Moodle sign-in:      ${config.moodle.token ? `app token (from ${config.moodle.tokenSource})` : "none yet (run: unicosm signin moodle)"}`,
    `Modules on:        moodle${OPTIONAL_PROVIDERS.filter((name) => config.providers.has(name)).map((name) => `, ${name}`).join("")}`,
    `Browser used:        ${describeBrowser(config.moodle.browserChannel)}`,
    `Browsers found:      ${[...browsers.map((browser) => browser.name), ...(bundled ? ["Unicosm's own Chromium (downloaded by setup)"] : [])].join(", ") || "none (sign-ins need one: unicosm setup --download-browser)"}`,
  ];
  if (config.providers.has("recordings")) {
    lines.push(`Recordings sign-in:  ${yesNo(fs.existsSync(config.moodle.browserProfile))} (unicosm signin recordings)`);
  }
  if (config.providers.has("union")) {
    lines.push(`Union sign-in:       ${yesNo(fs.existsSync(config.union.profileDirectory))} (unicosm signin union)`);
  }
  if (config.providers.has("timetable")) {
    const feeds = readFeeds();
    lines.push(`Timetable:           ${feeds.length ? `${feeds.length} calendar link${feeds.length === 1 ? "" : "s"} (${feeds.map((feed) => feed.name).join(", ")})` : "no calendar link yet (unicosm signin timetable); Moodle deadlines work without one"}`);
  }
  if (config.providers.has("studyspaces")) {
    const spaces = loadProfile().studySpaces;
    lines.push(`Study spaces:        ${spaces ? `${spaces.locations.length} places from the library's booking site` : "this university's profile lists none"}`);
  }
  if (config.providers.has("library") && config.libraryType === "syracuse") {
    lines.push(`Library catalogue:   Syracuse at ${config.syracuse.baseUrl} (no extra tools needed)`);
  } else if (config.providers.has("library")) {
    lines.push(`Library tool (uv):   ${hasCommand("uvx") ? "found" : "missing - install uv from https://docs.astral.sh/uv/ for library search"}`);
  }
  if (mode !== "local") {
    lines.push(`Relay:               ${process.env.UCL_PUBLIC_RELAY_ORIGIN ?? "not set (run: unicosm setup relay)"}`);
    lines.push(`Helper settings:     ${process.env.UCL_RELAY_WS_URL && process.env.UCL_RELAY_DEVICE_TOKEN ? "present" : "missing"}`);
  }
  return lines;
}
