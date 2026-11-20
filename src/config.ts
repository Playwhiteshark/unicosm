import { createRequire } from "node:module";
import path from "node:path";

export const PRIMO_MCP_CONSTRAINT = "mcp>=1.2,<2";
export const PRIMO_UPSTREAM_COMMIT = "9637a0d31df506db0aecec181d33c3b09d8c88ac";

export interface MoodleConfig {
  siteUrl: string;
  token?: string;
  entrypoint: string;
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

export interface AppConfig {
  moodle: MoodleConfig;
  union: UnionConfig;
  primo: PrimoConfig;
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

export function resolveMoodleEntrypoint(): string {
  const require = createRequire(import.meta.url);
  const packageJson = require.resolve("moodle-mcp/package.json");
  return path.join(path.dirname(packageJson), "dist", "server.js");
}

export function loadConfig(): AppConfig {
  const moodleSite = trimmed("UCL_MOODLE_URL") ?? trimmed("MOODLE_URL") ?? "https://moodle.ucl.ac.uk";
  const moodleToken = trimmed("UCL_MOODLE_TOKEN") ?? trimmed("MOODLE_TOKEN");
  const browserProfile = path.resolve(trimmed("UCL_MOODLE_BROWSER_PROFILE") ?? ".local/moodle-browser-profile");
  const browserChannel =
    trimmed("UCL_MOODLE_BROWSER_CHANNEL") ?? (process.platform === "win32" ? "msedge" : "chromium");
  const unionSite = trimmed("UCL_UNION_URL") ?? "https://studentsunionucl.org";
  const unionProfile = path.resolve(trimmed("UCL_UNION_BROWSER_PROFILE") ?? ".local/union-browser-profile");
  const unionChannel = trimmed("UCL_UNION_BROWSER_CHANNEL") ?? (process.platform === "win32" ? "msedge" : "chromium");

  return {
    moodle: {
      siteUrl: moodleSite.replace(/\/+$/, ""),
      ...(moodleToken ? { token: moodleToken } : {}),
      entrypoint: resolveMoodleEntrypoint(),
      browserProfile,
      browserChannel,
      // Windows assistant calls must not create visible browser windows. The
      // explicit auth command remains headed. Hosted Linux defaults to headed
      // Chromium under Xvfb because that is the proven portable session path.
      browserHeadless: optionalBoolean("UCL_MOODLE_BROWSER_HEADLESS") ?? process.platform === "win32",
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
    primo: {
      enabled: trimmed("UCL_STUDY_DISABLE_PRIMO") !== "1",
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
        PRIMO_BASE_URL: "https://ucl.primo.exlibrisgroup.com/primaws/rest/pub",
        PRIMO_VID: "44UCL_INST:UCL_VU2",
        PRIMO_INSTITUTION_NAME: "UCL",
        PRIMO_TAB_EVERYTHING: "Everything",
        PRIMO_SCOPE_COMBINED: "MyInst_and_CI",
      },
    },
    readingListsBaseUrl: (trimmed("UCL_READING_LISTS_BASE_URL") ?? "https://readinglists.ucl.ac.uk").replace(
      /\/+$/,
      "",
    ),
    discoveryBaseUrl: (trimmed("UCL_DISCOVERY_BASE_URL") ?? "https://discovery.ucl.ac.uk").replace(/\/+$/, ""),
    documentCacheDirectory: path.resolve(trimmed("UCL_DOCUMENT_CACHE_DIR") ?? ".local/document-cache"),
  };
}
