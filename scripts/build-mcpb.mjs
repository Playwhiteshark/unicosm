#!/usr/bin/env node
/**
 * Build unicosm.mcpb, the Claude Desktop extension (MCP Bundle).
 *
 *   node scripts/build-mcpb.mjs [--no-build] [--out <file>]
 *
 * Steps:
 *   1. `npm run build` (skip with --no-build; dist/cli.js must then exist);
 *   2. stage a clean folder, build/mcpb/unicosm/, holding mcpb/manifest.json
 *      (its version set from package.json), dist/, profiles/, package.json,
 *      package-lock.json and LICENSE/README when present;
 *   3. install production dependencies into the staging folder only
 *      (`npm ci --omit=dev --ignore-scripts`; no runtime dependency needs an
 *      install script, and playwright-core downloads no browser);
 *   4. check the staged server starts far enough to print its help;
 *   5. validate the manifest and pack it with the official packer
 *      (@anthropic-ai/mcpb), writing build/unicosm.mcpb by default.
 *
 * package.json must be in the bundle: the server finds its own folder (and
 * the built-in profiles/) by looking for it.
 *
 * The extension only runs `unicosm serve`. Sign-ins still need the
 * command-line setup once, in a terminal: `npx -y unicosm-mcp setup`. The
 * extension and the command line share the same settings folder
 * (%APPDATA%\unicosm, ~/Library/Application Support/unicosm,
 * ~/.local/share/unicosm), so the extension picks those sign-ins up.
 *
 * build/ is gitignored. Nothing outside build/ is written.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The official packer, pinned so builds are repeatable. */
const MCPB_CLI = "@anthropic-ai/mcpb@2.1.2";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const buildDir = path.join(root, "build", "mcpb");
const stage = path.join(buildDir, "unicosm");
const out = path.resolve(root, option("--out") ?? path.join("build", "unicosm.mcpb"));

function log(message) {
  console.log(`[build-mcpb] ${message}`);
}

/**
 * Run npm/npx. On Windows they are .cmd shims that need cmd.exe, so every
 * argument here is kept free of spaces and quotes (paths are passed relative
 * to cwd).
 */
function run(command, commandArgs, cwd) {
  for (const arg of commandArgs) {
    if (/[\s"&|<>^]/.test(arg)) throw new Error(`Internal: argument with spaces or shell characters would break cmd.exe: ${arg}`);
  }
  log(`${path.relative(root, cwd) || "."}> ${command} ${commandArgs.join(" ")}`);
  const result = process.platform === "win32"
    ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", [command, ...commandArgs].join(" ")], { cwd, stdio: "inherit" })
    : spawnSync(command, commandArgs, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${commandArgs.join(" ")} failed (exit ${result.status}).`);
}

function copy(relative, required = true) {
  const from = path.join(root, relative);
  if (!fs.existsSync(from)) {
    if (required) throw new Error(`Missing ${relative}.`);
    return false;
  }
  fs.cpSync(from, path.join(stage, relative), { recursive: true });
  return true;
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

  if (!flag("--no-build")) run("npm", ["run", "build"], root);
  if (!fs.existsSync(path.join(root, "dist", "cli.js"))) throw new Error("dist/cli.js is missing; run `npm run build` first.");
  if (!fs.existsSync(path.join(root, "package-lock.json"))) throw new Error("package-lock.json is missing; `npm ci` needs it.");

  log(`staging ${path.relative(root, stage)}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(root, "mcpb", "manifest.json"), "utf8"));
  if (manifest.version !== pkg.version) log(`manifest version ${manifest.version} -> ${pkg.version} (from package.json)`);
  manifest.version = pkg.version;
  fs.writeFileSync(path.join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  copy("dist");
  copy("profiles");
  copy("package.json");
  copy("package-lock.json");
  for (const name of ["LICENSE", "LICENSE.md", "LICENSE.txt", "README.md", "THIRD_PARTY.md"]) copy(name, false);
  if (!["LICENSE", "LICENSE.md", "LICENSE.txt"].some((name) => fs.existsSync(path.join(stage, name)))) {
    log("warning: no LICENSE file found; the bundle ships without one.");
  }

  run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], stage);

  // The staged copy must run on its own: `help` loads the CLI without
  // starting the stdio server or touching any sign-in.
  const smoke = spawnSync(process.execPath, [path.join(stage, "dist", "cli.js"), "help"], { cwd: stage, encoding: "utf8" });
  if (smoke.status !== 0 || !/\bserve\b/.test(smoke.stdout)) {
    throw new Error(`The staged server did not start:\n${smoke.stdout}\n${smoke.stderr}`);
  }
  log("staged server starts");

  run("npx", ["-y", MCPB_CLI, "validate", "unicosm/manifest.json"], buildDir);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const packed = path.join(buildDir, "unicosm.mcpb");
  fs.rmSync(packed, { force: true });
  run("npx", ["-y", MCPB_CLI, "pack", "unicosm", "unicosm.mcpb"], buildDir);
  if (path.resolve(packed) !== out) {
    fs.rmSync(out, { force: true });
    fs.renameSync(packed, out);
  }
  log(`wrote ${path.relative(root, out)} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
  log("Reminder: users still run `npx -y unicosm-mcp setup` once for sign-ins.");
}

try {
  main();
} catch (error) {
  console.error(`[build-mcpb] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
