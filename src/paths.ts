/**
 * Where this computer's own data lives: settings, sign-ins, browser profiles
 * and the document cache. None of it is ever inside the code, so updating the
 * code cannot touch it and it is never committed.
 *
 * Order:
 *   1. STUDY_CONNECTOR_HOME, if set (the container images set /data);
 *   2. an existing `.local` folder next to package.json (checkouts set up
 *      before December 2026 keep working where they are);
 *   3. the normal per-user folder for the operating system:
 *        Windows  %APPDATA%\study-connector
 *        macOS    ~/Library/Application Support/study-connector
 *        Linux    $XDG_DATA_HOME/study-connector (default ~/.local/share/study-connector)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR_NAME = "study-connector";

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

export function userDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  if (platform === "win32") return path.join(env.APPDATA?.trim() || path.join(home, "AppData", "Roaming"), APP_DIR_NAME);
  if (platform === "darwin") return path.join(home, "Library", "Application Support", APP_DIR_NAME);
  return path.join(env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share"), APP_DIR_NAME);
}

export function legacyDataDir(): string {
  return path.join(packageRoot(), ".local");
}

export function dataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const explicit = env.STUDY_CONNECTOR_HOME?.trim();
  if (explicit) return path.resolve(explicit);
  const legacy = legacyDataDir();
  if (fs.existsSync(legacy)) return legacy;
  return userDataDir(env, platform);
}

/** A path inside the data folder. */
export function dataPath(...parts: string[]): string {
  return path.join(dataDir(), ...parts);
}

/** The settings file written by `study-connector setup`. */
export function settingsFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.STUDY_CONNECTOR_SETTINGS?.trim() || path.join(dataDir(env), "settings.env"));
}
