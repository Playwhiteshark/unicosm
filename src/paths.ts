/**
 * Where this computer's own data lives: settings, sign-ins, browser profiles
 * and the document cache. None of it is ever inside the code, so updating the
 * code cannot touch it and it is never committed.
 *
 * Order:
 *   1. UNICOSM_HOME, if set (the container images set /data);
 *   2. an existing `.local` folder next to package.json (checkouts set up
 *      before December 2026 keep working where they are);
 *   3. the normal per-user folder for the operating system (a `study-connector`
 *      folder from before the rename is used if there is no `unicosm` one):
 *        Windows  %APPDATA%\unicosm
 *        macOS    ~/Library/Application Support/unicosm
 *        Linux    $XDG_DATA_HOME/unicosm (default ~/.local/share/unicosm)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR_NAME = "unicosm";
/** The folder name and settings prefix used before the project was renamed. */
export const LEGACY_APP_DIR_NAME = "study-connector";
const LEGACY_PREFIX = "STUDY_CONNECTOR_";
const PREFIX = "UNICOSM_";

/** Copy STUDY_CONNECTOR_* settings to UNICOSM_* where the new name isn't set. */
export function applyLegacySettingNames(env: NodeJS.ProcessEnv = process.env): void {
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(LEGACY_PREFIX) || value === undefined) continue;
    const renamed = PREFIX + key.slice(LEGACY_PREFIX.length);
    if (env[renamed] === undefined) env[renamed] = value;
  }
}

let cachedRoot: string | undefined;

/** The folder that holds this package's package.json. */
export function packageRoot(): string {
  if (cachedRoot) return cachedRoot;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(dir, "package.json"))) return (cachedRoot = dir);
    const parent = path.dirname(dir);
    if (parent === dir) return (cachedRoot = process.cwd());
    dir = parent;
  }
}

function userDataBase(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  if (platform === "win32") return env.APPDATA?.trim() || path.join(home, "AppData", "Roaming");
  if (platform === "darwin") return path.join(home, "Library", "Application Support");
  return env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
}

export function userDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = fs.existsSync,
): string {
  const base = userDataBase(env, platform);
  const current = path.join(base, APP_DIR_NAME);
  const legacy = path.join(base, LEGACY_APP_DIR_NAME);
  return !exists(current) && exists(legacy) ? legacy : current;
}

export function legacyDataDir(): string {
  return path.join(packageRoot(), ".local");
}

export function dataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const explicit = env.UNICOSM_HOME?.trim() || env.STUDY_CONNECTOR_HOME?.trim();
  if (explicit) return path.resolve(explicit);
  const legacy = legacyDataDir();
  if (fs.existsSync(legacy)) return legacy;
  return userDataDir(env, platform);
}

/** A path inside the data folder. */
export function dataPath(...parts: string[]): string {
  return path.join(dataDir(), ...parts);
}

/** The settings file written by `unicosm setup`. */
export function settingsFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.UNICOSM_SETTINGS?.trim() || env.STUDY_CONNECTOR_SETTINGS?.trim() || path.join(dataDir(env), "settings.env"));
}
