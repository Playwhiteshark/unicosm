import "../load-settings.js";

import fs from "node:fs";
import path from "node:path";

import { chromium } from "playwright-core";

import { loadConfig } from "../config.js";
import { unionStorageStatePath } from "../union/browser-state.js";
import { signinHostAllowed } from "./browser-auth.js";
import {
  describeHostedState,
  mergeHostedState,
  parseHostedState,
  type HostedBrowserState,
} from "./state-store.js";
import { launchTarget } from "../browser/select.js";

/**
 * Laptop-side helper for the hosted runtime.
 *
 *   npm run hosted:push-state            seed/replace the cloud sign-in state
 *   npm run hosted:signin-link -- moodle print a phone sign-in link
 *   npm run hosted:status                show what the cloud state holds
 *
 * Seeding copies cookies for UCL, Students' Union and Microsoft sign-in hosts
 * from the connector's own dedicated browser profiles (never the normal
 * browser profile) to the runtime over HTTPS. Only cookie counts/domains are
 * printed.
 */

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required in the local .env (see docs/CLOUD-RUN.md).`);
  return value;
}

function relevant(state: HostedBrowserState): HostedBrowserState {
  return {
    cookies: state.cookies.filter((cookie) => signinHostAllowed(`https://${cookie.domain.replace(/^\./, "")}/`)),
    origins: state.origins.filter((origin) => signinHostAllowed(origin.origin)),
  };
}

async function readMoodleProfile(profileDirectory: string, channel: string): Promise<HostedBrowserState> {
  if (!fs.existsSync(profileDirectory)) return { cookies: [], origins: [] };
  const context = await chromium.launchPersistentContext(profileDirectory, { ...launchTarget(channel), headless: true });
  try {
    return await context.storageState() as HostedBrowserState;
  } finally {
    await context.close();
  }
}

async function call(pathname: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const base = required("UCL_RUNTIME_URL").replace(/\/+$/, "");
  const response = await fetch(`${base}${pathname}`, {
    ...init,
    headers: { Authorization: `Bearer ${required("UCL_RUNTIME_TOKEN")}`, "Content-Type": "application/json", ...init.headers },
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok || body.ok !== true) throw new Error(`Runtime ${pathname} failed: ${String(body.error ?? response.status)}`);
  return body;
}

async function main(): Promise<void> {
  const [command = "push", provider] = process.argv.slice(2);
  if (command === "status") {
    const body = await call("/state/summary");
    console.log(JSON.stringify({ store: body.store, cookieCount: body.cookieCount, domains: body.domains }, null, 2));
    return;
  }
  if (command === "call") {
    // Verification helper: run one approved tool on the cloud runtime and print
    // only whether it succeeded plus a short, size-bounded preview.
    if (!provider) throw new Error("Usage: npm run hosted:call -- <tool> [json-arguments]");
    const args = process.argv[4] ? JSON.parse(process.argv[4]) as Record<string, unknown> : {};
    const base = required("UCL_RUNTIME_URL").replace(/\/+$/, "");
    const response = await fetch(`${base}/call`, {
      method: "POST",
      headers: { Authorization: `Bearer ${required("UCL_RUNTIME_TOKEN")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ tool: provider, arguments: args }),
    });
    const body = await response.json() as { ok?: boolean; content?: string; error?: string };
    console.log(JSON.stringify({ ok: body.ok === true, chars: body.content?.length ?? 0, error: body.error }, null, 2));
    if (body.ok !== true) process.exitCode = 1;
    return;
  }
  if (command === "link") {
    if (provider !== "moodle" && provider !== "union") throw new Error("Usage: npm run hosted:signin-link -- moodle|union");
    console.log(String((await call("/signin-link", { method: "POST", body: JSON.stringify({ provider }) })).link));
    return;
  }

  const config = loadConfig();
  const moodle = await readMoodleProfile(config.moodle.browserProfile, config.moodle.browserChannel);
  const unionFile = unionStorageStatePath(config.union.profileDirectory);
  const union = fs.existsSync(unionFile)
    ? parseHostedState(fs.readFileSync(unionFile, "utf8"))
    : { cookies: [], origins: [] };
  const state = relevant(mergeHostedState(moodle, union));
  if (state.cookies.length === 0) {
    throw new Error("No local sign-in cookies found. Run `study-connector signin recordings` and/or `study-connector signin union` first.");
  }
  console.error(`Uploading ${describeHostedState(state).cookieCount} sign-in cookies from ${path.basename(config.moodle.browserProfile)} and the Union state.`);
  const body = await call("/state", { method: "PUT", body: JSON.stringify(state) });
  console.log(JSON.stringify({ store: body.store, cookieCount: body.cookieCount, domains: body.domains }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
