#!/usr/bin/env node
/**
 * unicosm: one command for every way of running the connector.
 * See src/modes/index.ts for the ways to run it.
 */
import "./load-settings.js";

import path from "node:path";
import { fileURLToPath } from "node:url";

import { configuredMode } from "./modes/index.js";

const HELP = `unicosm - read-only study assistant connector

Getting started
  unicosm setup              Guided setup: checks, modules, sign-ins, connecting your assistant
  unicosm setup relay        Set up the relay so web and phone assistants can reach you
  unicosm status             What is set up on this computer (no secrets shown)
  unicosm version            The installed version

For an assistant setting it up for you (no questions in a terminal; JSON out)
  unicosm setup --plan       What's on this computer and what can be set up
  unicosm setup --apply      Save every choice at once (--university <id> | --moodle-url <url>,
                             --modules default|all|none|<list>, --mode local|helper,
                             --assistants installed|none|<list>, --download-browser)
  unicosm setup --check <university>  What works at a university (Moodle address, website or email
                             domain), from public pages; --courses after the Moodle sign-in
  unicosm setup --download-browser   Download the private Chromium used for sign-ins (about 280 MB)

Running (see "Ways to run it" in the README)
  unicosm serve              For assistants on this computer (they start this themselves)
  unicosm helper             Connect this computer to your relay (web and phone assistants)
  unicosm start              Run whatever your setup chose (the helper, or nothing)

Sign-ins (each opens one visible browser window; sign in normally)
  unicosm signin moodle      Moodle (gives the Moodle app token)
  unicosm signin timetable   add your timetable's calendar (iCal) link (--page: paste it into a local page)
  unicosm signin recordings  Lecture recordings (Panopto)
  unicosm signin union       Students' Union account (UCL only)
  Add --status to check a Moodle sign-in, --forget to delete it.
`;

/** Run a one-shot script module as if it had been started directly. */
async function runScript(relative: string, args: string[]): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, relative);
  process.argv = [process.argv[0]!, file, ...args];
  await import(new URL(`./${relative.replace(/\\/g, "/")}`, import.meta.url).href);
}

async function main(argv: string[]): Promise<void> {
  const [command = "serve", ...rest] = argv;
  switch (command) {
    case "serve":
      return (await import("./modes/local.js")).runLocal();
    case "helper":
      return (await import("./modes/helper.js")).runHelper();
    case "start": {
      const mode = configuredMode();
      if (mode === "helper") return (await import("./modes/helper.js")).runHelper();
      console.error("Your setup is \"just this computer\": your assistants start the connector themselves, so there is nothing to start. Run `unicosm setup relay` to add web and phone assistants.");
      return;
    }
    case "setup":
      return (await import("./setup/wizard.js")).runSetup(rest);
    case "status": {
      const { statusLines } = await import("./status.js");
      console.log(statusLines().join("\n"));
      return;
    }
    case "signin": {
      const [what, ...flags] = rest;
      if (what === "moodle") return runScript("auth/moodle-app.js", flags);
      if (what === "recordings") return runScript("auth/moodle-browser.js", flags);
      if (what === "union") return runScript("auth/union-browser.js", flags);
      if (what === "timetable") return (await import("./timetable/local.js")).addTimetableLink(flags);
      throw new Error("Usage: unicosm signin <moodle|recordings|union|timetable>");
    }
    case "version":
    case "--version":
    case "-v": {
      const { packageVersion } = await import("./setup/wizard.js");
      const { packageRoot } = await import("./paths.js");
      console.log(packageVersion(packageRoot()));
      return;
    }
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
