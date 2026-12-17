import fs from "node:fs";
import path from "node:path";

import { resolveBrowser } from "./browser/select.js";
import { dataPath } from "./paths.js";
import { libraryType, loadProfile, type LibraryType } from "./profiles.js";

export const PRIMO_MCP_CONSTRAINT = "mcp>=1.2,<2";
export const PRIMO_UPSTREAM_COMMIT = "9637a0d31df506db0aecec181d33c3b09d8c88ac";

export interface MoodleConfig {
  siteUrl: string;
  /** Moodle app (mobile web service) token; see docs/AUTH.md. */
  token?: string;
  tokenSource?: "environment" | "token-file";
  /** Time zone used to show Moodle activity dates. */
  timeZone: string;
  browserProfile: string;
  browserChannel: string;
  browserHeadless: boolean;
  browserIdleTimeoutMs: number;
}

export interface UnionConfig {
  siteUrl: string;
  profileDirectory: string;
  channel: string;
  headless: boolean;
  idleTimeoutMs: number;
}

export interface PrimoConfig {
  enabled: boolean;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface SyracuseConfig {
  enabled: boolean;
  /** Catalogue address, e.g. https://library.example.edu. */
  baseUrl: string;
}

/** Optional modules. Moodle is the core and is always on. */
export const OPTIONAL_PROVIDERS = ["recordings", "union", "readinglists", "library", "discovery", "timetable", "studyspaces"] as const;
export type OptionalProvider = (typeof OPTIONAL_PROVIDERS)[number];

export interface MoodleAppTokenFile {
  version: 1;
  siteUrl: string;
  token: string;
  obtainedAt: string;
}

export interface AppConfig {
  /** The university profile the defaults came from (UNICOSM_PROFILE; default ucl). */
  profile: { id: string; name: string };
  /** Which optional modules are switched on (UNICOSM_PROVIDERS; default: the profile's list). */
  providers: Set<OptionalProvider>;
  moodle: MoodleConfig;
  union: UnionConfig;
  /** Which catalogue software the library module talks to (the profile's library.type). */
  libraryType: LibraryType;
  primo: PrimoConfig;
  syracuse: SyracuseConfig;
  readingListsBaseUrl: string;
  discoveryBaseUrl: string;
  documentCacheDirectory: string;
}

function trimmed(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function browserIdleTimeoutMs(name: string): number {
  const raw = trimmed(name) ?? trimmed("UCL_BROWSER_IDLE_TIMEOUT_MS") ?? "120000";
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} and UCL_BROWSER_IDLE_TIMEOUT_MS must be non-negative integer milliseconds.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${name} and UCL_BROWSER_IDLE_TIMEOUT_MS must be safe integer milliseconds.`);
  }
  return value;
}

function optionalBoolean(name: string): boolean | undefined {
  const raw = trimmed(name);
  if (raw === undefined) return undefined;
  if (raw === "1") return true;
  if (raw === "0") return false;
  throw new Error(`${name} must be 1 or 0 when set.`);
}

export function moodleAppTokenFile(): string {
  return path.resolve(trimmed("UCL_MOODLE_APP_TOKEN_FILE") ?? dataPath("moodle-app-token.json"));
}

/** The token written by `unicosm signin moodle`, if it is for this site. */
function readTokenFile(siteUrl: string): string | undefined {
  try {
    const saved = JSON.parse(fs.readFileSync(moodleAppTokenFile(), "utf8")) as Partial<MoodleAppTokenFile>;
    if (saved.version !== 1 || typeof saved.token !== "string" || !saved.token) return undefined;
    if (saved.siteUrl && saved.siteUrl.replace(/\/+$/, "") !== siteUrl) return undefined;
    return saved.token;
  } catch {
    return undefined;
  }
}

export function enabledProviders(
  raw = trimmed("UNICOSM_PROVIDERS"),
  profileModules?: readonly string[],
): Set<OptionalProvider> {
  if (!raw && profileModules) return enabledProviders(profileModules.join(",") || "none");
  if (!raw || raw.toLowerCase() === "all") return new Set(OPTIONAL_PROVIDERS);
  const wanted = raw.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (wanted.includes("none")) return new Set();
  const unknown = wanted.filter((name) => name !== "moodle" && !(OPTIONAL_PROVIDERS as readonly string[]).includes(name));
  if (unknown.length > 0) {
    throw new Error(`UNICOSM_PROVIDERS has unknown module(s): ${unknown.join(", ")}. Known: ${OPTIONAL_PROVIDERS.join(", ")}, or all/none.`);
  }
  return new Set(wanted.filter((name): name is OptionalProvider => (OPTIONAL_PROVIDERS as readonly string[]).includes(name)));
}

export function loadConfig(): AppConfig {
  const profile = loadProfile();
  const moodleSite = (trimmed("UCL_MOODLE_URL") ?? trimmed("MOODLE_URL") ?? profile.moodleUrl).replace(/\/+$/, "");
  const envToken = trimmed("UCL_MOODLE_TOKEN") ?? trimmed("MOODLE_TOKEN");
  const fileToken = envToken ? undefined : readTokenFile(moodleSite);
  const moodleToken = envToken ?? fileToken;
  const browserProfile = path.resolve(trimmed("UCL_MOODLE_BROWSER_PROFILE") ?? dataPath("moodle-browser-profile"));
  // One browser for everything (see src/browser/select.ts); the older
  // per-provider channel settings still win when set.
  const browser = resolveBrowser(trimmed("UNICOSM_BROWSER"));
  const browserChannel = trimmed("UCL_MOODLE_BROWSER_CHANNEL") ?? browser;
  const unionSite = trimmed("UCL_UNION_URL") ?? profile.unionUrl ?? "";
  const unionProfile = path.resolve(trimmed("UCL_UNION_BROWSER_PROFILE") ?? dataPath("union-browser-profile"));
  const unionChannel = trimmed("UCL_UNION_BROWSER_CHANNEL") ?? browser;

  const providers = enabledProviders(undefined, profile.modules);
  if (trimmed("UCL_STUDY_DISABLE_PRIMO") === "1") providers.delete("library");
  const library = profile.library;
  const libraryKind = libraryType(library);
  // PRIMO_* settings apply to Primo only; a Syracuse catalogue comes from the profile.
  const primoBase = libraryKind === "primo" ? trimmed("PRIMO_BASE_URL") ?? library?.baseUrl : undefined;
  const syracuseBase = libraryKind === "syracuse" ? library?.baseUrl.replace(/\/+$/, "") : undefined;
  const readingListsBaseUrl = (trimmed("UCL_READING_LISTS_BASE_URL") ?? profile.readingListsUrl ?? "").replace(/\/+$/, "");
  const discoveryBaseUrl = (trimmed("UCL_DISCOVERY_BASE_URL") ?? profile.discoveryUrl ?? "").replace(/\/+$/, "");
  // A module whose address nobody gave stays off rather than guessing.
  if (!primoBase && !syracuseBase) providers.delete("library");
  if (!readingListsBaseUrl) providers.delete("readinglists");
  if (!discoveryBaseUrl) providers.delete("discovery");
  if (!unionSite) providers.delete("union");

  return {
    profile: { id: profile.id, name: profile.name },
    providers,
    moodle: {
      siteUrl: moodleSite,
      ...(moodleToken ? { token: moodleToken, tokenSource: envToken ? "environment" as const : "token-file" as const } : {}),
      timeZone: trimmed("MOODLE_TIMEZONE") ?? profile.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      browserProfile,
      browserChannel,
      // Assistant calls never open a visible window. Sign-in commands are the
      // only visible windows. The container images set this to 0 because they
      // run headed Chromium inside a virtual display (Xvfb), the proven path
      // past UCL's bot checks; nothing is shown on any screen there either.
      browserHeadless: optionalBoolean("UCL_MOODLE_BROWSER_HEADLESS") ?? true,
      browserIdleTimeoutMs: browserIdleTimeoutMs("UCL_MOODLE_BROWSER_IDLE_TIMEOUT_MS"),
    },
    union: {
      siteUrl: unionSite.replace(/\/+$/, ""),
      profileDirectory: unionProfile,
      channel: unionChannel,
      // The Union site is ordinary server-rendered Drupal. Use a headless
      // browser for authenticated read-only calls after the one-time headed
      // login probe. Override only if a compatibility issue is discovered.
      headless: optionalBoolean("UCL_UNION_BROWSER_HEADLESS") ?? true,
      idleTimeoutMs: browserIdleTimeoutMs("UCL_UNION_BROWSER_IDLE_TIMEOUT_MS"),
    },
    libraryType: libraryKind,
    primo: {
      enabled: providers.has("library") && libraryKind === "primo",
      command: "uvx",
      args: [
        // Upstream does not bound its `mcp` dependency; mcp 2.x removed
        // FastMCP and breaks the pinned commit on any fresh resolve.
        "--with",
        PRIMO_MCP_CONSTRAINT,
        "--from",
        `git+https://github.com/geheharidas/primo-mcp-server@${PRIMO_UPSTREAM_COMMIT}`,
        "primo-mcp-server",
      ],
      env: {
        PRIMO_BASE_URL: primoBase ?? "",
        PRIMO_VID: trimmed("PRIMO_VID") ?? library?.vid ?? "",
        PRIMO_INSTITUTION_NAME: trimmed("PRIMO_INSTITUTION_NAME") ?? library?.institutionName ?? profile.name,
        PRIMO_TAB_EVERYTHING: trimmed("PRIMO_TAB_EVERYTHING") ?? library?.tab ?? "Everything",
        PRIMO_SCOPE_COMBINED: trimmed("PRIMO_SCOPE_COMBINED") ?? library?.scope ?? "MyInst_and_CI",
      },
    },
    syracuse: {
      enabled: providers.has("library") && libraryKind === "syracuse",
      baseUrl: syracuseBase ?? "",
    },
    readingListsBaseUrl,
    discoveryBaseUrl,
    documentCacheDirectory: path.resolve(trimmed("UCL_DOCUMENT_CACHE_DIR") ?? dataPath("document-cache")),
  };
}
