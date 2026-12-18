/**
 * Setup for an assistant doing it for the student, with no questions in a terminal.
 *
 *   unicosm setup --plan     what is on this computer and what can be set up (JSON on stdout)
 *   unicosm setup --apply    save every choice at once from flags, connect assistants (JSON on stdout)
 *
 * The assistant reads the plan, asks the student only what it can't work out, then applies. Sign-ins
 * stay separate commands because each opens the university's own login page for the student:
 * `signin moodle`, `signin recordings`, `signin union`, and `signin timetable --page` (a local page for
 * pasting the calendar link, so it never passes through the chat). Human-readable progress goes to
 * stderr; stdout carries only the JSON.
 */
import fs from "node:fs";
import path from "node:path";

import { checkMoodleSite } from "../auth/moodle-public-config.js";
import { bundledChromiumPath, installedBrowsers, resolveBrowser } from "../browser/select.js";
import { loadConfig, OPTIONAL_PROVIDERS, type OptionalProvider } from "../config.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";
import { configuredMode, type RunMode } from "../modes/index.js";
import { dataDir, packageRoot, settingsFile } from "../paths.js";
import { listProfiles, loadProfile, profileIdFor, saveUserProfile, type UniversityProfile } from "../profiles.js";
import { hasCommand } from "../status.js";
import { readFeeds } from "../timetable/local.js";
import { unionStorageStatePath } from "../union/browser-state.js";
import { assistantTargets, connectAssistant, SERVER_NAME, type AssistantTarget } from "./assistants.js";
import { readSettingsFile, updateSettingsFile } from "./settings-file.js";
import { downloadPrivateChromium, launchCommand, moduleText, packageVersion, supportedModules } from "./wizard.js";

type Json = Record<string, unknown>;

/** How the student (or the assistant) runs this same Unicosm again. */
export function cliPrefix(root = packageRoot(), version = packageVersion(root)): string {
  if (/[\\/]_npx[\\/]/.test(root)) return `npx -y unicosm-mcp@${version}`;
  if (hasCommand("unicosm")) return "unicosm";
  return `node "${path.join(root, "dist", "cli.js")}"`;
}

function isConnected(target: AssistantTarget): boolean | null {
  if (!target.file) return null;
  try {
    const text = fs.readFileSync(target.file, "utf8");
    return target.id === "codex" ? text.includes(`[mcp_servers.${SERVER_NAME}]`) : Boolean((JSON.parse(text) as { mcpServers?: Json }).mcpServers?.[SERVER_NAME]);
  } catch {
    return false;
  }
}

function browserState(): { found: string[]; ownChromium: boolean; usable: boolean } {
  const found = installedBrowsers().map((browser) => browser.name);
  const ownChromium = Boolean(bundledChromiumPath());
  return { found, ownChromium, usable: found.length > 0 || ownChromium };
}

function signinState(): Json {
  try {
    const config = loadConfig();
    return {
      moodle: Boolean(config.moodle.token),
      recordings: fs.existsSync(browserStorageStatePath(config.moodle.browserProfile)),
      union: fs.existsSync(unionStorageStatePath(config.union.profileDirectory)),
      timetableLinks: readFeeds().length,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function describeModules(profile: UniversityProfile): Json[] {
  return supportedModules(profile).map((name) => ({ name, about: moduleText(name, profile), onByDefault: (profile.modules ?? []).includes(name) }));
}

export function setupPlan(): Json {
  const saved = readSettingsFile(settingsFile());
  const profileId = saved.get("UNICOSM_PROFILE");
  const prefix = cliPrefix();
  return {
    unicosm: packageVersion(packageRoot()),
    command: prefix,
    settingsFolder: dataDir(),
    configured: profileId
      ? { university: profileId, modules: (saved.get("UNICOSM_PROVIDERS") ?? "").split(",").filter((name) => name && name !== "none"), mode: saved.get("UNICOSM_MODE") ?? "local", browser: saved.get("UNICOSM_BROWSER") ?? "auto" }
      : null,
    universities: listProfiles().map((entry) => {
      const profile = loadProfile(entry.id);
      return { id: entry.id, name: entry.name, builtIn: entry.builtIn, moodleUrl: profile.moodleUrl, modules: describeModules(profile) };
    }),
    otherUniversity: "Any Moodle with the Moodle app allowed: --apply --moodle-url https://... --name \"...\" (checked before saving). Other systems: see the skill's add-a-university guide.",
    browser: { ...browserState(), neededFor: "every sign-in (Moodle always; recordings and the Students' Union where used)", download: `${prefix} setup --download-browser (about 280 MB, a private Chromium with no shortcut)` },
    uv: { found: hasCommand("uvx"), neededFor: "library search on Primo catalogues only" },
    assistants: assistantTargets().map((target) => ({ id: target.id, name: target.label, installed: target.present, connected: target.present ? isConnected(target) : false })),
    signins: signinState(),
    modes: { local: "assistants on this computer (default)", helper: "also web and phone assistants through a relay: run setup relay in a terminal the student can see" },
  };
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return value;
}

async function chooseUniversity(args: string[], saved: Map<string, string>): Promise<{ id: string; created?: Json }> {
  const moodleUrl = flag(args, "--moodle-url")?.replace(/\/+$/, "");
  if (moodleUrl) {
    if (!/^https:\/\//.test(moodleUrl)) throw new Error("--moodle-url must start with https://.");
    const check = await checkMoodleSite(moodleUrl);
    if (check.status === "not-confirmed" && !args.includes("--force")) {
      throw new Error(`${moodleUrl} isn't confirmed as a Moodle that allows the Moodle app: ${check.detail}. Check the address (copy it from the browser on the Moodle home page). If it is right, the university may have switched the Moodle app off; add --force to save it anyway and try the sign-in.`);
    }
    const site = check.status === "app-allowed" ? check.config : undefined;
    const name = flag(args, "--name") ?? site?.sitename ?? new URL(moodleUrl).hostname;
    const timeZone = flag(args, "--time-zone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const id = profileIdFor(name);
    const file = saveUserProfile(id, { name, moodleUrl: (site?.wwwroot ?? moodleUrl).replace(/\/+$/, ""), timeZone, modules: ["recordings", "timetable"] });
    const moodleApp = check.status === "app-allowed" ? "allowed" : check.status === "bot-check" ? "not checked: the site's bot check answered; the sign-in runs in a real browser, which passes it" : "not confirmed (--force)";
    return { id, created: { profile: id, file, moodleApp } };
  }
  const id = flag(args, "--university") ?? saved.get("UNICOSM_PROFILE");
  if (!id) throw new Error("Say which university: --university <id from --plan> or --moodle-url https://...");
  loadProfile(id);
  return { id };
}

function chooseModules(args: string[], profile: UniversityProfile): OptionalProvider[] {
  const offered = supportedModules(profile);
  const value = flag(args, "--modules") ?? "default";
  if (value === "none") return [];
  if (value === "default") return offered.filter((name) => (profile.modules ?? []).includes(name));
  if (value === "all") return offered;
  const wanted = value.split(",").map((name) => name.trim()).filter(Boolean);
  const unknown = wanted.filter((name) => !(OPTIONAL_PROVIDERS as readonly string[]).includes(name));
  if (unknown.length) throw new Error(`Unknown module(s): ${unknown.join(", ")}. Known: ${OPTIONAL_PROVIDERS.join(", ")}.`);
  const unsupported = wanted.filter((name) => !offered.includes(name as OptionalProvider));
  if (unsupported.length) throw new Error(`${profile.name} has no address for: ${unsupported.join(", ")}. Add them to the university's profile first (add-a-university guide).`);
  return wanted as OptionalProvider[];
}

export async function applySetup(args: string[]): Promise<Json> {
  const file = settingsFile();
  const saved = readSettingsFile(file);
  const university = await chooseUniversity(args, saved);
  const profile = loadProfile(university.id);
  const modules = chooseModules(args, profile);
  const mode = (flag(args, "--mode") ?? saved.get("UNICOSM_MODE") ?? "local") as RunMode;
  configuredMode({ UNICOSM_MODE: mode });
  const browserSetting = flag(args, "--browser") ?? saved.get("UNICOSM_BROWSER") ?? "auto";
  resolveBrowser(browserSetting);

  const result: Json = { university: { id: university.id, name: profile.name, moodleUrl: profile.moodleUrl, ...(university.created ? { created: university.created } : {}) }, modules, mode };

  let browser = browserState();
  if (!browser.usable && args.includes("--download-browser")) {
    process.stderr.write("Downloading a private Chromium for sign-ins (about 280 MB). Playwright may print a WARNING box about project dependencies; it is harmless here.\n");
    downloadPrivateChromium();
    browser = browserState();
  }
  result.browser = browser;

  updateSettingsFile(file, {
    UNICOSM_PROFILE: university.id,
    UCL_MOODLE_URL: undefined,
    MOODLE_TIMEZONE: undefined,
    UNICOSM_PROVIDERS: modules.length ? modules.join(",") : "none",
    UNICOSM_BROWSER: browser.usable && !browser.found.length ? "chromium" : browserSetting,
    UNICOSM_MODE: mode,
  });
  result.settingsFile = file;

  const which = flag(args, "--assistants") ?? "installed";
  const targets = assistantTargets();
  const chosen = which === "none" ? [] : which === "installed" ? targets.filter((target) => target.present) : targets.filter((target) => which.split(",").includes(target.id));
  const launch = launchCommand();
  result.assistants = chosen.map((target) => {
    try {
      return { id: target.id, done: true, message: connectAssistant(target, launch) };
    } catch (error) {
      return { id: target.id, done: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  const prefix = cliPrefix();
  const signins = signinState();
  const next: Json[] = [];
  if (!browser.usable) next.push({ step: "browser", command: `${prefix} setup --download-browser`, why: "Every sign-in opens the university's login page in a browser, and none was found." });
  if (!signins.moodle) next.push({ step: "moodle", command: `${prefix} signin moodle`, why: "Opens the university's Moodle login in a browser window; the student signs in and it closes by itself (up to 5 minutes)." });
  if (modules.includes("recordings") && !signins.recordings) next.push({ step: "recordings", command: `${prefix} signin recordings`, why: "Opens Moodle in Unicosm's own browser profile for lecture recordings; the student signs in, then closes the window." });
  if (modules.includes("union") && !signins.union) next.push({ step: "union", command: `${prefix} signin union`, why: "Opens the Students' Union login; the student signs in." });
  if (modules.includes("timetable") && !signins.timetableLinks) next.push({ step: "timetable", command: `${prefix} signin timetable --page`, why: "Opens a page on this computer where the student pastes their timetable's calendar link (it never goes through the chat). Optional: Moodle deadlines work without it." });
  if (mode === "helper") next.push({ step: "relay", command: `${prefix} setup relay`, why: "Needs a terminal the student can see: it signs in to Cloudflare and prints a pairing code." });
  next.push({ step: "restart", why: "Restart each connected assistant (quit it fully), then call connector_status and courses to check." });
  result.next = next;
  return result;
}
