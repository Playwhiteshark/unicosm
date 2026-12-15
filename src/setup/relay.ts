/**
 * `unicosm setup relay`: deploy your own copy of the relay (our
 * Cloudflare Worker in relay-worker/) and connect this computer to it.
 *
 * What it does, asking before each step that touches your accounts:
 *   1. makes sure the relay's packages are installed;
 *   2. signs Wrangler (Cloudflare's tool) in to your Cloudflare account;
 *   3. writes <settings folder>/relay/wrangler.jsonc, your copy of the Worker
 *      settings with your Worker name and storage ID (kept with your settings,
 *      so it survives updates and npx caches);
 *   4. creates the relay's storage and its three secrets (random, never shown
 *      again except the pairing code), and deploys;
 *   5. saves the relay address and this device's token in your settings file.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { dataDir, packageRoot, settingsFile } from "../paths.js";
import type { Prompter } from "./prompt.js";
import { runTool } from "./run-tool.js";
import { readSettingsFile, updateSettingsFile } from "./settings-file.js";

const ACCOUNT_ID = "local_account";

export function relayDir(): string {
  return path.join(packageRoot(), "relay-worker");
}

/** Remove // and /* *\/ comments outside strings, so JSON.parse can read a .jsonc file. */
export function stripJsonComments(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inString) {
      out += char;
      if (char === "\\") out += text[++i] ?? "";
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 1;
    } else {
      out += char;
    }
  }
  return out;
}

/** Your copy of the Worker settings: the template with your name and storage ID. */
export function localWranglerConfig(template: string, name: string, kvId: string, relayRoot?: string): string {
  const config = JSON.parse(stripJsonComments(template)) as Record<string, unknown>;
  config.name = name;
  config.kv_namespaces = [{ binding: "OAUTH_KV", id: kvId }];
  if (relayRoot) {
    // The file lives outside relay-worker/, and Wrangler resolves `main` from the file's folder.
    config.main = path.join(relayRoot, String(config.main ?? "src/index.ts")).replace(/\\/g, "/");
    delete config.$schema;
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

export function parseKvId(output: string): string | undefined {
  return /\b([0-9a-f]{32})\b/.exec(output)?.[1];
}

export function parseWorkerUrl(output: string): string | undefined {
  return /https:\/\/[a-z0-9.-]+\.workers\.dev/i.exec(output)?.[0];
}

function wrangler(args: string[], options: { capture?: boolean } = {}): { ok: boolean; output: string } {
  const result = runTool("npx", ["--no-install", "wrangler", ...args], {
    cwd: relayDir(),
    stdio: options.capture ? ["inherit", "pipe", "pipe"] : "inherit",
    timeout: 10 * 60_000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (options.capture) process.stderr.write(output);
  return { ok: result.status === 0, output };
}

const secret = () => randomBytes(32).toString("hex");

export async function setupRelay(prompt: Prompter): Promise<void> {
  const dir = relayDir();
  if (!fs.existsSync(path.join(dir, "wrangler.jsonc"))) {
    prompt.say("The relay's code (the relay-worker folder) is missing from this install.");
    prompt.say("Reinstall Unicosm, or clone the repository and run `unicosm setup relay` from it.");
    return;
  }
  prompt.say(
    "The relay is a small Cloudflare Worker that gives web and phone assistants (claude.ai, ChatGPT) an address to reach "
    + "you at. It stores no UCL passwords or files: calls go through it to your computer (or your always-on machine). "
    + "Cloudflare's free plan is enough.",
  );
  if (!(await prompt.yes("Set up the relay now?", prompt.interactive))) return;

  if (!fs.existsSync(path.join(dir, "node_modules"))) {
    prompt.say("Installing the relay's packages in relay-worker...");
    const locked = fs.existsSync(path.join(dir, "package-lock.json"));
    const install = runTool("npm", [locked ? "ci" : "install", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit" });
    if (install.status !== 0) throw new Error("npm install in relay-worker failed.");
  }

  const who = wrangler(["whoami"], { capture: true });
  if (!who.ok || /not authenticated|not logged in/i.test(who.output)) {
    await prompt.pause("A browser window will open at Cloudflare. Log in (or create a free account) and allow Wrangler.");
    if (!wrangler(["login"]).ok) throw new Error("Cloudflare login did not finish.");
  }

  const localConfig = path.join(dataDir(), "relay", "wrangler.jsonc");
  // A clone set up before this kept its copy in relay-worker/wrangler.local.jsonc.
  const earlier = [localConfig, path.join(dir, "wrangler.local.jsonc")].find((file) => fs.existsSync(file));
  let existing: Record<string, unknown> | undefined;
  if (earlier) existing = JSON.parse(stripJsonComments(fs.readFileSync(earlier, "utf8"))) as Record<string, unknown>;
  const name = await prompt.ask("Name for your relay Worker (letters, digits, dashes)", String(existing?.name ?? "unicosm-relay"));
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error("Use lower-case letters, digits and dashes for the Worker name.");

  let kvId = (existing?.kv_namespaces as Array<{ id?: string }> | undefined)?.[0]?.id;
  if (!kvId) {
    prompt.say("Creating the relay's storage (a Cloudflare KV namespace)...");
    const created = wrangler(["kv", "namespace", "create", `${name}-oauth`], { capture: true });
    kvId = parseKvId(created.output);
    if (!created.ok || !kvId) throw new Error("Could not create the KV namespace; see Wrangler's message above.");
  }
  fs.mkdirSync(path.dirname(localConfig), { recursive: true });
  const template = fs.readFileSync(path.join(dir, "wrangler.jsonc"), "utf8");
  const keptVars = (existing?.vars ?? {}) as Record<string, unknown>;
  const written = JSON.parse(localWranglerConfig(template, name, kvId, dir)) as Record<string, unknown>;
  written.vars = { ...(written.vars as Record<string, unknown>), ...keptVars };
  fs.writeFileSync(localConfig, `${JSON.stringify(written, null, 2)}\n`);
  prompt.say(`Wrote ${localConfig} (your Worker settings).`);

  const saved = readSettingsFile(settingsFile());
  const firstDeploy = !saved.get("UCL_RELAY_DEVICE_TOKEN");
  const secrets = firstDeploy
    ? { DEVICE_TOKEN: secret(), PAIRING_SECRET: secret().slice(0, 24), REVIEWER_PAIRING_SECRET: secret() }
    : undefined;
  let secretsFile: string | undefined;
  if (secrets) {
    secretsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "relay-")), "secrets.json");
    fs.writeFileSync(secretsFile, JSON.stringify(secrets), { mode: 0o600 });
  }
  let deployed: { ok: boolean; output: string };
  try {
    prompt.say("Deploying the relay...");
    deployed = wrangler(["deploy", "--config", localConfig, ...(secretsFile ? ["--secrets-file", secretsFile] : [])], { capture: true });
  } finally {
    if (secretsFile) fs.rmSync(path.dirname(secretsFile), { recursive: true, force: true });
  }
  if (!deployed.ok) throw new Error("Relay deploy failed; see Wrangler's message above.");
  const url = parseWorkerUrl(deployed.output)
    ?? await prompt.ask("Relay address shown above (https://...)", saved.get("UCL_PUBLIC_RELAY_ORIGIN") ?? "");
  const origin = new URL(url).origin;

  updateSettingsFile(settingsFile(), {
    UNICOSM_MODE: saved.get("UNICOSM_MODE") === "server" ? "server" : "helper",
    UCL_PUBLIC_RELAY_ORIGIN: origin,
    UCL_RELAY_MCP_URL: `${origin}/mcp`,
    UCL_RELAY_WS_URL: `${origin.replace(/^https:/, "wss:")}/device`,
    UCL_RELAY_ACCOUNT_ID: ACCOUNT_ID,
    ...(secrets ? { UCL_RELAY_DEVICE_TOKEN: secrets.DEVICE_TOKEN, UCL_RELAY_PAIRING_SECRET: secrets.PAIRING_SECRET } : {}),
  });

  const pairing = secrets?.PAIRING_SECRET ?? saved.get("UCL_RELAY_PAIRING_SECRET");
  prompt.say("");
  prompt.say("Relay ready. To connect a web or phone assistant:");
  prompt.say(`  1. Add a custom connector (claude.ai: Settings > Connectors; ChatGPT: Settings > Apps) with this address:`);
  prompt.say(`       ${origin}/mcp`);
  prompt.say(`  2. When the relay's approval page asks for the pairing code, enter:`);
  prompt.say(`       ${pairing ?? "(the code from your first relay setup, saved as UCL_RELAY_PAIRING_SECRET in your settings file)"}`);
  prompt.say("  3. Keep `unicosm helper` running on this computer (setup can start it when you log in).");
}
