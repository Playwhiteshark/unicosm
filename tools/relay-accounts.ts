/**
 * Administrative tool for the relay's additional-account registry.
 *
 * The working copy lives in the gitignored `.local/relay-accounts.json` on the
 * operator's machine and is pushed as the ACCOUNT_REGISTRY Worker secret. The
 * owner account is never described here. Secrets (runtime tokens, invitation
 * codes) are never printed except a freshly minted invitation code, once.
 *
 *   npx tsx tools/relay-accounts.ts register <id> <runtime-url>   (runtime token on stdin)
 *   npx tsx tools/relay-accounts.ts invite <id> [days]            (prints a one-time code)
 *   npx tsx tools/relay-accounts.ts enable|disable|remove <id>
 *   npx tsx tools/relay-accounts.ts list
 *   npx tsx tools/relay-accounts.ts push                          (wrangler secret put)
 *   npx tsx tools/relay-accounts.ts signin-path <id>              (for the runtime env)
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ACCOUNT_ID_PATTERN,
  approvedRuntimeOrigin,
  parseAccountRegistry,
  type RelayAccount,
} from "../relay-worker/src/account-registry.js";
import { dataPath } from "../src/paths.js";

type RegistryFile = { version: 1; accounts: RelayAccount[] };

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWNER_ACCOUNT_ID = "local_account";
const REVIEWER_ACCOUNT_ID = "reviewer_demo";

export function registryPath(root = repoRoot): string {
  return process.env.UCL_RELAY_ACCOUNTS_FILE?.trim() || dataPath("relay-accounts.json");
}

export function loadRegistry(file = registryPath()): RegistryFile {
  if (!fs.existsSync(file)) return { version: 1, accounts: [] };
  const raw = fs.readFileSync(file, "utf8");
  return { version: 1, accounts: parseAccountRegistry(raw, { ownerId: OWNER_ACCOUNT_ID, reviewerId: REVIEWER_ACCOUNT_ID }) };
}

export function saveRegistry(registry: RegistryFile, file = registryPath()): void {
  // Validate before writing so a bad edit never reaches the Worker.
  parseAccountRegistry(JSON.stringify(registry), { ownerId: OWNER_ACCOUNT_ID, reviewerId: REVIEWER_ACCOUNT_ID });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(registry, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function registerAccount(registry: RegistryFile, id: string, runtimeUrl: string, runtimeToken: string): RegistryFile {
  if (!ACCOUNT_ID_PATTERN.test(id)) throw new Error("Account id must match ^[a-z][a-z0-9-]{2,15}$.");
  if (!approvedRuntimeOrigin(runtimeUrl)) throw new Error("Runtime URL must be an https *.run.app origin.");
  const existing = registry.accounts.find((account) => account.id === id);
  const accounts = registry.accounts.filter((account) => account.id !== id);
  accounts.push({
    id,
    // New accounts start disabled until the operator invites and enables them.
    enabled: existing?.enabled ?? false,
    runtimeUrl: new URL(runtimeUrl).origin,
    runtimeToken: runtimeToken.trim(),
    signinHandle: existing?.signinHandle ?? crypto.randomBytes(24).toString("base64url"),
    ...(existing?.invitation ? { invitation: existing.invitation } : {}),
  });
  return { version: 1, accounts };
}

export function inviteAccount(registry: RegistryFile, id: string, days: number, now = Date.now()): { registry: RegistryFile; code: string } {
  if (!Number.isFinite(days) || days <= 0 || days > 30) throw new Error("Invitation lifetime must be 1-30 days.");
  const account = registry.accounts.find((candidate) => candidate.id === id);
  if (!account) throw new Error(`Unknown account ${id}.`);
  const code = `ucl-${crypto.randomBytes(24).toString("base64url")}`;
  const sha256 = crypto.createHash("sha256").update(code).digest("hex");
  account.invitation = { sha256, expiresAt: now + days * 24 * 60 * 60 * 1000 };
  return { registry, code };
}

function setEnabled(registry: RegistryFile, id: string, enabled: boolean): RegistryFile {
  const account = registry.accounts.find((candidate) => candidate.id === id);
  if (!account) throw new Error(`Unknown account ${id}.`);
  account.enabled = enabled;
  return registry;
}

function pushRegistry(registry: RegistryFile): void {
  const payload = JSON.stringify(registry);
  parseAccountRegistry(payload, { ownerId: OWNER_ACCOUNT_ID, reviewerId: REVIEWER_ACCOUNT_ID });
  const result = spawnSync("npx", ["wrangler", "secret", "put", "ACCOUNT_REGISTRY"], {
    cwd: path.join(repoRoot, "relay-worker"),
    input: payload,
    stdio: ["pipe", "inherit", "inherit"],
    shell: process.platform === "win32",
  });
  if (result.status !== 0) throw new Error("wrangler secret put ACCOUNT_REGISTRY failed.");
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main(argv: string[]): Promise<void> {
  const [command, id, extra] = argv;
  const registry = loadRegistry();
  switch (command) {
    case "register": {
      if (!id || !extra) throw new Error("Usage: register <id> <runtime-url>  (runtime token on stdin)");
      const token = await readStdin();
      saveRegistry(registerAccount(registry, id, extra, token));
      console.log(`Registered ${id} (disabled until enabled). Sign-in path: /signin/a/${loadRegistry().accounts.find((a) => a.id === id)!.signinHandle}`);
      return;
    }
    case "invite": {
      if (!id) throw new Error("Usage: invite <id> [days]");
      const { registry: next, code } = inviteAccount(registry, id, Number(extra ?? "7"));
      saveRegistry(next);
      console.log("One-time invitation code (shown once; send it privately, then run push):");
      console.log(code);
      return;
    }
    case "enable":
    case "disable":
      if (!id) throw new Error(`Usage: ${command} <id>`);
      saveRegistry(setEnabled(registry, id, command === "enable"));
      console.log(`${id} ${command}d locally. Run push to apply.`);
      return;
    case "remove":
      if (!id) throw new Error("Usage: remove <id>");
      saveRegistry({ version: 1, accounts: registry.accounts.filter((account) => account.id !== id) });
      console.log(`${id} removed locally. Run push to apply.`);
      return;
    case "signin-path": {
      const account = registry.accounts.find((candidate) => candidate.id === id);
      if (!account) throw new Error(`Unknown account ${id ?? ""}.`);
      console.log(`/signin/a/${account.signinHandle}`);
      return;
    }
    case "list":
      for (const account of registry.accounts) {
        const invite = account.invitation
          ? account.invitation.expiresAt > Date.now() ? `invite until ${new Date(account.invitation.expiresAt).toISOString()}` : "invite expired"
          : "no invite";
        console.log(`${account.id}\t${account.enabled ? "enabled" : "disabled"}\t${account.runtimeUrl}\t${invite}`);
      }
      if (registry.accounts.length === 0) console.log("(no additional accounts)");
      return;
    case "push":
      pushRegistry(registry);
      console.log(`Pushed ACCOUNT_REGISTRY with ${registry.accounts.length} account(s).`);
      return;
    default:
      throw new Error("Commands: register, invite, enable, disable, remove, list, push, signin-path");
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
