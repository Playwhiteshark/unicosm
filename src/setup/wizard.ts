/**
 * `unicosm setup`: the guided setup. It asks one thing at a time,
 * says what it is about to do, and writes only to the settings file (and to
 * an assistant's config file, or a login item, after you say yes).
 *
 * Flags: --yes (take every default, no questions), --no-signin,
 * --no-assistants. `unicosm setup relay` runs only the relay part.
 * An assistant setting it up for the student uses --plan and --apply instead (src/setup/agent.ts),
 * and --download-browser fetches the private Chromium on its own.
 */
import "../load-settings.js";

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bundledChromiumPath, describeBrowser, installedBrowsers, resolveBrowser } from "../browser/select.js";
import { OPTIONAL_PROVIDERS, type OptionalProvider } from "../config.js";
import { configuredMode, RUN_MODE_SUMMARY, type RunMode } from "../modes/index.js";
import { dataDir, packageRoot, settingsFile } from "../paths.js";
import { DEFAULT_PROFILE, libraryType, listProfiles, loadProfile, profileIdFor, saveUserProfile, type UniversityProfile } from "../profiles.js";
import { hasCommand } from "../status.js";
import { assistantTargets, connectAssistant, snippets, type LaunchCommand } from "./assistants.js";
import { helperCommand, installAutostart } from "./autostart.js";
import { Prompter } from "./prompt.js";
import { setupRelay } from "./relay.js";
import { runTool } from "./run-tool.js";
import { readSettingsFile, updateSettingsFile } from "./settings-file.js";

const MODULE_TEXT: Record<OptionalProvider, string> = {
  recordings: "Lecture recordings and transcripts (Panopto through Moodle; needs a browser sign-in)",
  union: "Students' Union account: memberships, bookings, tickets... (needs a browser sign-in)",
  readinglists: "Reading lists (Talis Aspire)",
  library: "Library catalogue search (Ex Libris Primo; needs uv)",
  discovery: "UCL Discovery research repository (UCL only)",
  timetable: "Timetable from your own calendar link, plus Moodle deadlines",
  studyspaces: "Free library study spaces (group rooms, pods), read-only",
};

/** How setup describes a module for this profile. */
export function moduleText(name: OptionalProvider, profile: UniversityProfile): string {
  if (name === "library" && libraryType(profile.library) === "syracuse") return "Library catalogue search (Archimed Syracuse)";
  return MODULE_TEXT[name];
}

/** Modules a profile can offer: recordings anywhere, the rest only where the profile gives their address. */
export function supportedModules(profile: UniversityProfile): OptionalProvider[] {
  return OPTIONAL_PROVIDERS.filter((name) => {
    if (name === "recordings" || name === "timetable") return true;
    if (name === "studyspaces") return Boolean(profile.studySpaces);
    if (name === "union") return Boolean(profile.unionUrl);
    if (name === "readinglists") return Boolean(profile.readingListsUrl);
    if (name === "library") return Boolean(profile.library);
    return Boolean(profile.discoveryUrl);
  });
}

export function packageVersion(root: string): string {
  try {
    return (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
  } catch {
    return "latest";
  }
}

/**
 * How an assistant on this computer should start the connector.
 *
 * Apps started from the macOS Dock (or a Linux desktop) get a short PATH without /usr/local/bin or
 * Homebrew, so a bare `npx` fails there with "spawn npx ENOENT", and npx's own `#!/usr/bin/env node`
 * can't find node either. So outside Windows the entry names npx by its full path, next to the node
 * that runs setup, and gives the server a PATH that starts with that node's folder.
 */
export function launchCommand(
  root = packageRoot(),
  platform: NodeJS.Platform = process.platform,
  version = packageVersion(root),
  nodePath = process.execPath,
  exists: (file: string) => boolean = (file) => fs.existsSync(file),
): LaunchCommand {
  // Under `npx`, this copy sits in npm's cache, which npm may clear: point assistants at npx instead,
  // pinned to this version (npx keeps using a cached copy of an unversioned name; setup from a newer release moves the pin).
  if (/[\\/]_npx[\\/]/.test(root)) {
    const spec = `unicosm-mcp@${version}`;
    if (platform === "win32") return { command: "cmd", args: ["/c", "npx", "-y", spec, "serve"] };
    const nodeDir = path.posix.dirname(nodePath.replace(/\\/g, "/"));
    const npx = path.posix.join(nodeDir, "npx");
    return {
      command: exists(npx) ? npx : "npx",
      args: ["-y", spec, "serve"],
      env: { PATH: [nodeDir, "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter((dir, index, all) => all.indexOf(dir) === index).join(":") },
    };
  }
  return { command: nodePath, args: [path.join(root, "dist", "cli.js"), "serve"] };
}

/** Re-run this same CLI as a child (sign-in windows run in their own process). */
function runSelf(args: string[]): boolean {
  const self = fileURLToPath(new URL("../cli." + (import.meta.url.endsWith(".ts") ? "ts" : "js"), import.meta.url));
  const result = spawnSync(process.execPath, [...process.execArgv, self, ...args], { stdio: "inherit" });
  return result.status === 0;
}

/** Download Playwright's Chromium (about 280 MB). Its output goes to stderr, so stdout stays clean for --apply. */
export function downloadPrivateChromium(): boolean {
  const require = createRequire(import.meta.url);
  const cli = path.join(path.dirname(require.resolve("playwright-core/package.json")), "cli.js");
  return spawnSync(process.execPath, [cli, "install", "chromium"], { stdio: ["inherit", process.stderr, process.stderr] }).status === 0;
}

const DOWNLOAD_TEXT = "Setup can download a private copy of Chromium (about 280 MB). It gets no shortcut and does not become your default browser. Playwright, which downloads it, may print a WARNING box about project dependencies: that is harmless here.";

function browserUsable(): boolean {
  return installedBrowsers().length > 0 || Boolean(bundledChromiumPath());
}

export async function runSetup(args: string[]): Promise<void> {
  if (args.includes("--check")) {
    const index = args.indexOf("--check");
    const input = args[index + 1];
    try {
      if (!input || input.startsWith("--")) throw new Error("--check needs a Moodle address, the university's website or an email domain.");
      const { checkUniversity } = await import("./university-check.js");
      let moodleToken: { siteUrl: string; token: string } | undefined;
      if (args.includes("--courses")) {
        await import("../load-settings.js");
        const { loadConfig } = await import("../config.js");
        const config = loadConfig();
        if (config.moodle.token) moodleToken = { siteUrl: config.moodle.siteUrl, token: config.moodle.token };
      }
      const result = await checkUniversity(input, { courses: args.includes("--courses"), ...(moodleToken ? { moodleToken } : {}) });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`);
      process.exitCode = 1;
    }
    return;
  }
  if (args.includes("--plan") || args.includes("--apply")) {
    const agent = await import("./agent.js");
    try {
      const result = args.includes("--plan") ? agent.setupPlan() : await agent.applySetup(args);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`);
      process.exitCode = 1;
    }
    return;
  }
  if (args[0] === "--download-browser") {
    if (browserUsable() && !args.includes("--force")) {
      process.stderr.write("A browser for sign-ins is already available; nothing to download.\n");
      return;
    }
    process.stderr.write(`${DOWNLOAD_TEXT}\n`);
    if (!downloadPrivateChromium()) throw new Error("The Chromium download failed.");
    updateSettingsFile(settingsFile(), { UNICOSM_BROWSER: "chromium" });
    process.stderr.write("Downloaded. Sign-ins will use it.\n");
    return;
  }
  const prompt = new Prompter(args.includes("--yes"));
  try {
    if (args[0] === "relay") {
      await setupRelay(prompt);
      return;
    }
    await wizard(prompt, args);
  } finally {
    prompt.close();
  }
}

async function wizard(prompt: Prompter, args: string[]): Promise<void> {
  const file = settingsFile();
  const saved = readSettingsFile(file);
  let stepNumber = 0;
  const step = (title: string) => prompt.step(++stepNumber, title);
  prompt.say("Unicosm setup. Nothing is sent anywhere until you sign in, and every answer can be changed later.");
  prompt.say(`Your settings and sign-ins stay on this computer, in ${dataDir()}.`);

  if (!fs.existsSync(path.join(packageRoot(), "dist", "cli.js"))) {
    prompt.say("Building the connector first (npm run build)...");
    const build = runTool("npm", ["run", "build"], { cwd: packageRoot(), stdio: "inherit" });
    if (build.status !== 0) throw new Error("Build failed; fix the error above and run setup again.");
  }

  step("Your university");
  const OTHER = "__other__";
  const known = listProfiles();
  const picked = await prompt.choose("Which university?", [
    ...known.map((entry) => ({ value: entry.id, label: entry.builtIn ? entry.name : `${entry.name} (your profile)` })),
    { value: OTHER, label: "Somewhere else (any Moodle)" },
  ], saved.get("UNICOSM_PROFILE") ?? DEFAULT_PROFILE);
  let profileId = picked;
  if (picked === OTHER) {
    const name = await prompt.ask("University name", "My university");
    const moodleUrl = (await prompt.ask("Moodle address (https://...)", "")).replace(/\/+$/, "");
    if (!/^https:\/\//.test(moodleUrl)) throw new Error("The Moodle address must start with https://.");
    const timeZone = await prompt.ask("Time zone for dates", Intl.DateTimeFormat().resolvedOptions().timeZone);
    profileId = profileIdFor(name);
    const written = saveUserProfile(profileId, { name, moodleUrl, timeZone, modules: ["recordings", "timetable"] });
    prompt.say(`Saved your university profile to ${written}.`);
    prompt.say("Moodle and lecture recordings (if your Moodle uses Panopto) work now. To add your reading lists, library or other");
    prompt.say("university systems, ask an assistant with the Unicosm skill to \"add my university\": it checks each site's rules first.");
  }
  const profile = loadProfile(profileId);

  step("What to include (Moodle is always included)");
  const previous = saved.get("UNICOSM_PROVIDERS");
  const offered = supportedModules(profile);
  const wantedByDefault = previous && saved.get("UNICOSM_PROFILE") === profileId
    ? previous.split(",").map((value) => value.trim())
    : profile.modules ?? [];
  const modules: OptionalProvider[] = [];
  for (const name of offered) {
    if (await prompt.yes(`- ${moduleText(name, profile)}?`, wantedByDefault.includes(name) || previous === "all")) modules.push(name);
  }

  step("Browser for signing in");
  let browserSetting = saved.get("UNICOSM_BROWSER") ?? "auto";
  const extras = [modules.includes("recordings") ? "lecture recordings" : "", modules.includes("union") ? "the Students' Union" : ""].filter(Boolean);
  prompt.say(`Signing in opens your university's own login page in a browser window: Moodle${extras.length ? `, ${extras.join(" and ")}` : ""}. Unicosm uses a Chromium-family browser with its own separate profile, so your normal browser, tabs and logins are never touched.`);
  const found = installedBrowsers();
  if (found.length > 0) {
    const options = [
      { value: "auto", label: `Automatic (${describeBrowser(resolveBrowser("auto"))})` },
      ...found.map((browser) => ({ value: browser.name as string, label: `${browser.name} (${browser.executablePath})` })),
    ];
    browserSetting = await prompt.choose("Which browser should it use?", options, browserSetting);
  } else if (bundledChromiumPath()) {
    prompt.say("Using the private Chromium copy downloaded earlier.");
    browserSetting = "chromium";
  } else {
    prompt.say(`No Edge, Chrome, Brave or Chromium was found (Safari and Firefox can't be used for this). ${DOWNLOAD_TEXT}`);
    if (prompt.interactive && await prompt.yes("Download it?", true)) {
      if (!downloadPrivateChromium()) throw new Error("The Chromium download failed.");
      browserSetting = "chromium";
    } else {
      prompt.say("Without a browser, the Moodle sign-in can't open. Run `unicosm setup --download-browser` any time, or install Chrome or Edge.");
    }
  }

  if (modules.includes("library") && libraryType(profile.library) === "primo" && !hasCommand("uvx")) {
    prompt.say("The library search runs a small Python tool through uv, which isn't installed. Install uv (https://docs.astral.sh/uv/getting-started/installation/) and the library tools will work; everything else works without it.");
  }

  step("How you'll use it");
  const mode = await prompt.choose<RunMode>("Which assistants should reach it?", [
    { value: "local", label: RUN_MODE_SUMMARY.local },
    { value: "helper", label: RUN_MODE_SUMMARY.helper },
  ], savedMode(saved.get("UNICOSM_MODE")));

  updateSettingsFile(file, {
    UNICOSM_PROFILE: profileId,
    // The profile carries these now; older single settings would override it.
    UCL_MOODLE_URL: undefined,
    MOODLE_TIMEZONE: undefined,
    UNICOSM_PROVIDERS: modules.length ? modules.join(",") : "none",
    UNICOSM_BROWSER: browserSetting,
    UNICOSM_MODE: mode,
  });
  process.env.UNICOSM_BROWSER = browserSetting;
  prompt.say(`Saved to ${file}.`);

  if (!args.includes("--no-signin") && prompt.interactive) {
    step("Sign in");
    prompt.say("Each sign-in opens one browser window at your university's normal login page. Sign in as usual; the window closes by itself. Your password is never stored.");
    // A sign-in reads the keyboard itself, so ours is handed over while it runs.
    const signIn = (what: string[]) => prompt.handOver(() => runSelf(["signin", ...what]));
    if (await prompt.yes("Sign in to Moodle now?", true)) {
      if (!signIn(["moodle"]) && !browserUsable()) {
        prompt.say(`The Moodle sign-in needs a browser and none is available. ${DOWNLOAD_TEXT}`);
        if (await prompt.yes("Download it and try the sign-in again?", true)) {
          if (downloadPrivateChromium()) {
            updateSettingsFile(file, { UNICOSM_BROWSER: "chromium" });
            process.env.UNICOSM_BROWSER = "chromium";
            signIn(["moodle"]);
          } else {
            prompt.say("The download failed. Run `unicosm setup --download-browser` later, then `unicosm signin moodle`.");
          }
        }
      }
    }
    if (modules.includes("recordings") && await prompt.yes("Sign in for lecture recordings now?", true)) signIn(["recordings"]);
    if (modules.includes("union") && await prompt.yes("Sign in to the Students' Union now?", true)) signIn(["union"]);
    if (modules.includes("timetable") && await prompt.yes("Add your timetable's calendar link now? (opens a page in your browser to paste it)", true)) signIn(["timetable", "--page"]);
  }

  const launch = launchCommand();
  if (!args.includes("--no-assistants")) {
    step("Connect assistants on this computer");
    for (const target of assistantTargets().filter((candidate) => candidate.present)) {
      const where = target.file ? ` (edits ${target.file}, keeping a backup)` : "";
      // Only on a yes typed by the student: --yes never changes another program's config.
      if (prompt.interactive && await prompt.yes(`Add the connector to ${target.label}${where}?`, true)) {
        try {
          prompt.say(connectAssistant(target, launch));
        } catch (error) {
          prompt.say(`${target.label}: could not update it (${error instanceof Error ? error.message : String(error)}). Add it by hand with the snippet below.`);
        }
      }
    }
    prompt.say("\nTo add it to any other assistant by hand:");
    prompt.say(snippets(launch));
  }

  if (mode === "helper") {
    step("Web and phone assistants: the relay");
    await setupRelay(prompt);
    if (process.env.UCL_RELAY_DEVICE_TOKEN) {
      const helper = helperCommand(launch);
      if (prompt.interactive && await prompt.yes("Start the helper automatically when you log in?", false)) {
        prompt.say(installAutostart(helper, dataDir()));
      } else {
        prompt.say("Start it yourself when you want web and phone access: unicosm helper");
      }
    }
    prompt.say("For always-on use, run the helper on a machine that stays on instead of this computer (README, \"Ways to run it\"), or use the Cloudflare-only Worker, which needs no computer.");
  }

  step("Check");
  runSelf(["status"]);
  prompt.say("\nDone. Quit and reopen each assistant you connected so it loads Unicosm. Run `unicosm setup` again any time to change something.");
}

/** The saved way to run, as a choice; an unknown value starts at "local". */
function savedMode(value: string | undefined): RunMode {
  try {
    return configuredMode({ UNICOSM_MODE: value });
  } catch {
    return "local";
  }
}
