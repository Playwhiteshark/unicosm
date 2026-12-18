/**
 * Which browser program the connector drives.
 *
 * The connector never installs a browser behind your back and never touches
 * your normal browser profile. It runs an installed Chromium-family browser
 * (Edge, Chrome, Brave, Chromium) hidden, with its own separate profile.
 * Only if none is installed does setup offer to download a private copy of
 * Chromium (Playwright's build, about 280 MB, no shortcut, not your default
 * browser).
 *
 * Setting: UNICOSM_BROWSER = auto (default) | edge | chrome | brave |
 * chromium | <full path to a Chromium-family browser>. The older
 * UCL_MOODLE_BROWSER_CHANNEL / UCL_UNION_BROWSER_CHANNEL still win when set.
 *
 * The resolved value is either a Playwright channel name ("msedge", "chrome",
 * "chromium") or an absolute executable path; launchTarget() turns it into
 * Playwright launch options.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { chromium } from "playwright-core";

export const BROWSER_NAMES = ["edge", "chrome", "brave", "chromium"] as const;
export type BrowserName = (typeof BROWSER_NAMES)[number];

export interface InstalledBrowser {
  name: BrowserName;
  executablePath: string;
}

interface Probe {
  /** Absolute candidate paths. */
  paths?: string[];
  /** Program names looked up on PATH (Linux). */
  commands?: string[];
}

function windowsProbes(env: NodeJS.ProcessEnv): Record<BrowserName, Probe> {
  const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((value): value is string => Boolean(value));
  const under = (...parts: string[]) => roots.map((root) => path.join(root, ...parts));
  return {
    edge: { paths: under("Microsoft", "Edge", "Application", "msedge.exe") },
    chrome: { paths: under("Google", "Chrome", "Application", "chrome.exe") },
    brave: { paths: under("BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
    chromium: { paths: under("Chromium", "Application", "chrome.exe") },
  };
}

function macProbes(home: string): Record<BrowserName, Probe> {
  const app = (bundle: string, binary: string) => [
    path.join("/Applications", bundle, "Contents", "MacOS", binary),
    path.join(home, "Applications", bundle, "Contents", "MacOS", binary),
  ];
  return {
    edge: { paths: app("Microsoft Edge.app", "Microsoft Edge") },
    chrome: { paths: app("Google Chrome.app", "Google Chrome") },
    brave: { paths: app("Brave Browser.app", "Brave Browser") },
    chromium: { paths: app("Chromium.app", "Chromium") },
  };
}

const LINUX_PROBES: Record<BrowserName, Probe> = {
  edge: { commands: ["microsoft-edge", "microsoft-edge-stable"], paths: ["/opt/microsoft/msedge/msedge"] },
  chrome: { commands: ["google-chrome", "google-chrome-stable"], paths: ["/opt/google/chrome/chrome"] },
  brave: { commands: ["brave-browser", "brave"], paths: ["/opt/brave.com/brave/brave"] },
  chromium: { commands: ["chromium", "chromium-browser"], paths: ["/usr/bin/chromium", "/usr/bin/chromium-browser"] },
};

/** Preference order when UNICOSM_BROWSER is auto. */
export function preferenceOrder(platform: NodeJS.Platform): BrowserName[] {
  if (platform === "win32") return ["edge", "chrome", "brave", "chromium"];
  if (platform === "darwin") return ["chrome", "edge", "brave", "chromium"];
  return ["chrome", "chromium", "edge", "brave"];
}

export interface DetectOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (file: string) => boolean;
  which?: (command: string) => string | undefined;
}

function whichCommand(command: string): string | undefined {
  try {
    const found = execFileSync("which", [command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2_000 }).trim();
    return found || undefined;
  } catch {
    return undefined;
  }
}

/** Chromium-family browsers installed on this computer, in preference order. */
export function installedBrowsers(options: DetectOptions = {}): InstalledBrowser[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? ((file: string) => fs.existsSync(file));
  const which = options.which ?? (platform === "win32" ? () => undefined : whichCommand);
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || "";
  const probes = platform === "win32" ? windowsProbes(env) : platform === "darwin" ? macProbes(home) : LINUX_PROBES;
  const found: InstalledBrowser[] = [];
  for (const name of preferenceOrder(platform)) {
    const probe = probes[name];
    const hit = probe.paths?.find(exists) ?? probe.commands?.map(which).find((value): value is string => Boolean(value));
    if (hit) found.push({ name, executablePath: hit });
  }
  return found;
}

/** Playwright's own downloaded Chromium, if it has been downloaded. */
export function bundledChromiumPath(): string | undefined {
  try {
    const file = chromium.executablePath();
    return file && fs.existsSync(file) ? file : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Edge and Chrome go to Playwright by channel name, which finds them in their
 * standard locations and launches them exactly as before; other browsers by path.
 */
function asLaunchValue(browser: InstalledBrowser): string {
  if (browser.name === "edge") return "msedge";
  if (browser.name === "chrome") return "chrome";
  return browser.executablePath;
}

function looksLikePath(value: string): boolean {
  return value.includes("/") || value.includes("\\") || /\.exe$/i.test(value);
}

/**
 * Resolve a UNICOSM_BROWSER setting to a channel name or a path.
 * Never throws: a missing browser is reported when a browser is actually
 * needed (most Moodle tools need none).
 */
export function resolveBrowser(setting: string | undefined, options: DetectOptions = {}): string {
  const value = setting?.trim() || "auto";
  if (looksLikePath(value)) return path.resolve(value);
  const lower = value.toLowerCase();
  const installed = installedBrowsers(options);
  if (lower === "auto") return installed[0] ? asLaunchValue(installed[0]) : "chromium";
  if (lower === "chromium") return installed.find((browser) => browser.name === "chromium")?.executablePath ?? "chromium";
  if (lower === "edge" || lower === "msedge") return "msedge";
  if (lower === "chrome") return "chrome";
  if (lower === "brave") return installed.find((browser) => browser.name === "brave")?.executablePath ?? "brave";
  // Any other Playwright channel name (for example chrome-beta) passes through.
  return value;
}

export class BrowserNotFoundError extends Error {
  constructor(detail: string) {
    super(
      `${detail} Signing in (Moodle, and recordings or the Students' Union where you use them) opens your university's login page in a Chromium-family browser (Edge, Chrome, Brave or Chromium). `
      + "Install one, set UNICOSM_BROWSER to its full path, or run `unicosm setup --download-browser` to download a private Chromium (about 280 MB). "
      + "Without a browser, `unicosm signin moodle --paste` takes a Moodle app link instead.",
    );
    this.name = "BrowserNotFoundError";
  }
}

/** Playwright launch options for a resolved browser value. */
export function launchTarget(value: string): { channel: string } | { executablePath: string } {
  if (looksLikePath(value)) {
    if (!fs.existsSync(value)) throw new BrowserNotFoundError(`No browser at ${value}.`);
    return { executablePath: value };
  }
  if (value === "brave") throw new BrowserNotFoundError("Brave is not installed in a known location.");
  if (value === "chromium" && !bundledChromiumPath()) {
    throw new BrowserNotFoundError("No Chromium-family browser was found on this computer.");
  }
  return { channel: value };
}

/** A short human description, for status output. */
export function describeBrowser(value: string): string {
  if (value === "msedge") return "Microsoft Edge";
  if (value === "chrome") return "Google Chrome";
  if (value === "chromium") return "Chromium (private copy downloaded by setup)";
  if (!looksLikePath(value)) return value;
  const lower = value.toLowerCase();
  if (lower.includes("brave")) return `Brave (${value})`;
  if (lower.includes("edge")) return `Microsoft Edge (${value})`;
  if (lower.includes("chrome") && !lower.includes("chromium") && !lower.includes("ms-playwright")) return `Google Chrome (${value})`;
  return `Chromium (${value})`;
}
