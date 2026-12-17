#!/usr/bin/env node
/**
 * unicosm: one command for every way of running the connector.
 * See src/modes/index.ts for the three ways to run it.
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

Running (see "Ways to run it" in the README)
  unicosm serve              For assistants on this computer (they start this themselves)
  unicosm helper             Connect this computer to your relay (web and phone assistants)
  unicosm server             Run as the always-on HTTPS server (container images)
  unicosm start              Run whatever your setup chose (helper or server)

Sign-ins (each opens one visible browser window; sign in normally)
  unicosm signin moodle      Moodle (gives the Moodle app token)
  unicosm signin timetable   add your timetable's calendar (iCal) link
  unicosm signin recordings  Lecture recordings (Panopto)
  unicosm signin union       Students' Union account (UCL only)
  Add --status to check a Moodle sign-in, --forget to delete it.

Always-on server helpers
  unicosm server-push        Copy this computer's recordings/Union sign-ins to your server
  unicosm server-link <moodle|union>   Get a sign-in link from your server
  unicosm server-status      Ask your server what sign-ins it holds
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
    case "server":
      return (await import("./modes/server.js")).runServer();
    case "start": {
      const mode = configuredMode();
      if (mode === "helper") return (await import("./modes/helper.js")).runHelper();
      if (mode === "server") return (await import("./modes/server.js")).runServer();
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
    case "server-push":
      return runScript("hosted/push-state.js", ["push", ...rest]);
    case "server-link":
      return runScript("hosted/push-state.js", ["link", ...rest]);
    case "server-status":
      return runScript("hosted/push-state.js", ["status", ...rest]);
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
