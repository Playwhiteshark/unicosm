/**
 * `study-connector setup`: the guided setup. It asks one thing at a time,
 * says what it is about to do, and writes only to the settings file (and to
 * an assistant's config file, or a login item, after you say yes).
 *
 * Flags: --yes (take every default, no questions), --no-signin,
 * --no-assistants. `study-connector setup relay` runs only the relay part.
 */
import "../load-settings.js";

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bundledChromiumPath, describeBrowser, installedBrowsers, resolveBrowser } from "../browser/select.js";
import { OPTIONAL_PROVIDERS, type OptionalProvider } from "../config.js";
import { RUN_MODE_SUMMARY, type RunMode } from "../modes/index.js";
import { dataDir, packageRoot, settingsFile } from "../paths.js";
import { hasCommand } from "../status.js";
import { assistantTargets, connectAssistant, snippets, type LaunchCommand } from "./assistants.js";
import { installAutostart } from "./autostart.js";
import { Prompter } from "./prompt.js";
import { setupRelay } from "./relay.js";
import { runTool } from "./run-tool.js";
import { readSettingsFile, updateSettingsFile } from "./settings-file.js";

export const UCL_MOODLE = "https://moodle.ucl.ac.uk";

const MODULE_TEXT: Record<OptionalProvider, string> = {
  recordings: "Lecture recordings and transcripts (Panopto through Moodle; needs a browser sign-in)",
  union: "Students' Union account: memberships, bookings, tickets... (UCL's Union only; needs a browser sign-in)",
  readinglists: "Reading lists (Talis Aspire; UCL by default)",
  library: "Library catalogue search (Ex Libris Primo; UCL by default; needs uv)",
  discovery: "UCL Discovery research repository (UCL only)",
};

/** Modules switched on by default: everything at UCL, only the general ones elsewhere. */
export function defaultModules(moodleUrl: string): OptionalProvider[] {
  return moodleUrl.replace(/\/+$/, "") === UCL_MOODLE ? [...OPTIONAL_PROVIDERS] : ["recordings"];
}

/** How an assistant on this computer should start the connector. */
export function launchCommand(): LaunchCommand {
  const built = path.join(packageRoot(), "dist", "cli.js");
  return { command: process.execPath, args: [built, "serve"] };
}

/** Re-run this same CLI as a child (sign-in windows run in their own process). */
function runSelf(args: string[]): boolean {
  const self = fileURLToPath(new URL("../cli." + (import.meta.url.endsWith(".ts") ? "ts" : "js"), import.meta.url));
  const result = spawnSync(process.execPath, [...process.execArgv, self, ...args], { stdio: "inherit" });
  return result.status === 0;
}

function downloadPrivateChromium(): boolean {
  const require = createRequire(import.meta.url);
  const cli = path.join(path.dirname(require.resolve("playwright-core/package.json")), "cli.js");
  return spawnSync(process.execPath, [cli, "install", "chromium"], { stdio: "inherit" }).status === 0;
}

export async function runSetup(args: string[]): Promise<void> {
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
  prompt.say("Study Connector setup. Nothing is sent anywhere until you sign in, and every answer can be changed later.");
  prompt.say(`Your settings and sign-ins stay on this computer, in ${dataDir()}.`);

  if (!fs.existsSync(path.join(packageRoot(), "dist", "cli.js"))) {
    prompt.say("Building the connector first (npm run build)...");
    const build = runTool("npm", ["run", "build"], { cwd: packageRoot(), stdio: "inherit" });
    if (build.status !== 0) throw new Error("Build failed; fix the error above and run setup again.");
  }

  prompt.step(1, "Your Moodle");
  const moodleUrl = (await prompt.ask("Moodle address", saved.get("UCL_MOODLE_URL") ?? UCL_MOODLE)).replace(/\/+$/, "");
  new URL(moodleUrl);
  const timeZone = await prompt.ask("Time zone for dates", saved.get("MOODLE_TIMEZONE") ?? Intl.DateTimeFormat().resolvedOptions().timeZone);

  prompt.step(2, "What to include (Moodle is always included)");
  const previous = saved.get("STUDY_CONNECTOR_PROVIDERS");
  const wantedByDefault = previous ? previous.split(",").map((value) => value.trim()) : defaultModules(moodleUrl);
  const modules: OptionalProvider[] = [];
  for (const name of OPTIONAL_PROVIDERS) {
    if (await prompt.yes(`- ${MODULE_TEXT[name]}?`, wantedByDefault.includes(name) || previous === "all")) modules.push(name);
  }
  if (moodleUrl !== UCL_MOODLE && modules.some((name) => name !== "recordings")) {
    prompt.say("Note: reading lists, the library and Discovery point at UCL's services unless you set their addresses (see the README).");
  }

  prompt.step(3, "Browser (only for recordings and the Union)");
  let browserSetting = saved.get("STUDY_CONNECTOR_BROWSER") ?? "auto";
  const needsBrowser = modules.includes("recordings") || modules.includes("union");
  if (needsBrowser) {
    prompt.say("The connector drives a Chromium-family browser you already have, hidden and with its own profile: your normal browser, tabs and logins are never touched.");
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
      prompt.say("No Edge, Chrome, Brave or Chromium was found. Setup can download a private copy of Chromium (about 150 MB). It gets no shortcut and does not become your default browser.");
      if (await prompt.yes("Download it?", prompt.interactive)) {
        if (!downloadPrivateChromium()) throw new Error("The Chromium download failed.");
        browserSetting = "chromium";
      } else {
        prompt.say("Recordings and the Union will not work until a browser is available. Run setup again any time.");
      }
    }
  } else {
    prompt.say("Not needed: Moodle itself works through Moodle's app API with no browser.");
  }

  if (modules.includes("library") && !hasCommand("uvx")) {
    prompt.say("The library search runs a small Python tool through uv, which isn't installed. Install uv (https://docs.astral.sh/uv/getting-started/installation/) and the library tools will work; everything else works without it.");
  }

  prompt.step(4, "How you'll use it");
  const mode = await prompt.choose<RunMode>("Which assistants should reach it?", [
    { value: "local", label: RUN_MODE_SUMMARY.local },
    { value: "helper", label: RUN_MODE_SUMMARY.helper },
    { value: "server", label: `${RUN_MODE_SUMMARY.server} (needs a machine you run; see the README)` },
  ], (saved.get("STUDY_CONNECTOR_MODE") as RunMode | undefined) ?? "local");

  updateSettingsFile(file, {
    UCL_MOODLE_URL: moodleUrl,
    MOODLE_TIMEZONE: timeZone,
    STUDY_CONNECTOR_PROVIDERS: modules.length === OPTIONAL_PROVIDERS.length ? "all" : modules.length ? modules.join(",") : "none",
    STUDY_CONNECTOR_BROWSER: browserSetting,
    STUDY_CONNECTOR_MODE: mode,
  });
  prompt.say(`Saved to ${file}.`);

  if (!args.includes("--no-signin") && prompt.interactive) {
    prompt.step(5, "Sign in");
    prompt.say("Each sign-in opens one browser window at your university's normal login page. Sign in as usual; the window closes by itself. Your password is never stored.");
    if (await prompt.yes("Sign in to Moodle now?", true)) runSelf(["signin", "moodle"]);
    if (modules.includes("recordings") && await prompt.yes("Sign in for lecture recordings now?", true)) runSelf(["signin", "recordings"]);
    if (modules.includes("union") && await prompt.yes("Sign in to the Students' Union now?", true)) runSelf(["signin", "union"]);
  }

  const launch = launchCommand();
  if (!args.includes("--no-assistants")) {
    prompt.step(6, "Connect assistants on this computer");
    for (const target of assistantTargets().filter((candidate) => candidate.present)) {
      const where = target.file ? ` (edits ${target.file}, keeping a backup)` : "";
      if (await prompt.yes(`Add the connector to ${target.label}${where}?`, false)) {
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

  if (mode === "helper" || mode === "server") {
    prompt.step(7, "Web and phone assistants: the relay");
    await setupRelay(prompt);
    if (mode === "helper" && process.env.UCL_RELAY_DEVICE_TOKEN) {
      const helper = { command: launch.command, args: [launch.args[0]!, "helper"] };
      if (await prompt.yes("Start the helper automatically when you log in?", false)) {
        prompt.say(installAutostart(helper, dataDir()));
      } else {
        prompt.say("Start it yourself when you want web and phone access: study-connector helper");
      }
    }
    if (mode === "server") {
      prompt.say("For always-on use, run the connector on your always-on machine and point the relay at it. The README's \"Always on\" section explains what it needs; deploy/ has worked examples (a container on any computer, Google Cloud Run, a Raspberry Pi).");
    }
  }

  prompt.step(8, "Check");
  runSelf(["status"]);
  prompt.say("\nDone. Run `study-connector setup` again any time to change something.");
}
