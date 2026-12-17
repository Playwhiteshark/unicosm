/**
 * University profiles: the addresses and module list for one university, so
 * nothing about a particular university lives in the code.
 *
 * Built-in profiles ship in profiles/<name>.json (UCL today). Your own go in
 * <settings folder>/profiles/<name>.json; `unicosm setup` writes one when you
 * pick "somewhere else", and agents can write one using the skill's
 * add-a-university guide. UNICOSM_PROFILE picks one by name or path; the
 * default is "ucl". Every value can still be overridden by its own setting
 * (UCL_MOODLE_URL, PRIMO_*, ...).
 */
import type { StudySpacesProfile } from "./library/study-spaces.js";
import fs from "node:fs";
import path from "node:path";

import { dataDir, packageRoot } from "./paths.js";

export const DEFAULT_PROFILE = "ucl";

/** Library catalogue software. "primo" when a profile leaves it out. */
export const LIBRARY_TYPES = ["primo", "syracuse"] as const;
export type LibraryType = (typeof LIBRARY_TYPES)[number];

export interface LibraryProfile {
  /** "primo" (Ex Libris Primo VE, the default) or "syracuse" (Archimed Syracuse). */
  type?: LibraryType;
  /** Primo: the primaws REST address. Syracuse: the catalogue's address, e.g. https://library.example.edu. */
  baseUrl: string;
  /** Primo only. */
  vid?: string;
  /** Primo only. */
  institutionName?: string;
  /** Primo only. */
  tab?: string;
  /** Primo only. */
  scope?: string;
}

export function libraryType(library: LibraryProfile | undefined): LibraryType {
  return library?.type ?? "primo";
}

export interface UniversityProfile {
  /** Display name, e.g. "UCL". */
  name: string;
  moodleUrl: string;
  timeZone?: string;
  /** Optional modules switched on when UNICOSM_PROVIDERS isn't set. */
  modules?: string[];
  readingListsUrl?: string;
  library?: LibraryProfile;
  discoveryUrl?: string;
  unionUrl?: string;
  /** The Panopto site, for recordings in the Cloudflare-only Worker (a computer finds it through Moodle). */
  panoptoUrl?: string;
  /** Bookable study spaces (Springshare LibCal): where to look and which places/groups to offer. */
  studySpaces?: StudySpacesProfile;
  /** Where students find their private timetable calendar link (shown by setup and the timetable tools). */
  timetable?: TimetableProfile;
  /** University domains for the always-on home connection (deploy/home-egress). */
  egressHosts?: string[];
}

export interface TimetableProfile {
  /** One or two sentences: where the student copies their calendar (iCal) link. */
  help?: string;
  /** The timetable site, opened from setup. */
  url?: string;
}

export interface LoadedProfile extends UniversityProfile {
  /** The name it was chosen by, or the file path. */
  id: string;
  file: string;
}

export function builtInProfilesDir(): string {
  return path.join(packageRoot(), "profiles");
}

export function userProfilesDir(): string {
  return path.join(dataDir(), "profiles");
}

const looksLikePath = (value: string) => value.includes("/") || value.includes("\\") || value.endsWith(".json");

export function profileFile(id: string): string | undefined {
  if (looksLikePath(id)) return path.resolve(id);
  const name = id.toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`Profile names use letters, digits and dashes (got "${id}").`);
  return [path.join(userProfilesDir(), `${name}.json`), path.join(builtInProfilesDir(), `${name}.json`)].find((file) => fs.existsSync(file));
}

export function validateProfile(value: unknown, source: string): UniversityProfile {
  const fail = (why: string) => new Error(`University profile ${source}: ${why}`);
  if (!value || typeof value !== "object") throw fail("is not a JSON object.");
  const profile = value as Record<string, unknown>;
  if (typeof profile.name !== "string" || !profile.name.trim()) throw fail('needs a "name".');
  if (typeof profile.moodleUrl !== "string") throw fail('needs a "moodleUrl".');
  for (const key of ["moodleUrl", "readingListsUrl", "discoveryUrl", "unionUrl", "panoptoUrl"] as const) {
    const url = profile[key];
    if (url === undefined) continue;
    if (typeof url !== "string" || !/^https:\/\//.test(url)) throw fail(`"${key}" must be an https:// address.`);
  }
  if (profile.modules !== undefined && !(Array.isArray(profile.modules) && profile.modules.every((m) => typeof m === "string"))) {
    throw fail('"modules" must be a list of module names.');
  }
  if (profile.library !== undefined) {
    if (!profile.library || typeof profile.library !== "object" || Array.isArray(profile.library)) throw fail('"library" must be an object.');
    const library = profile.library as Record<string, unknown>;
    const type = library.type ?? "primo";
    if (!(LIBRARY_TYPES as readonly unknown[]).includes(type)) throw fail(`"library.type" must be one of: ${LIBRARY_TYPES.join(", ")}.`);
    if (typeof library.baseUrl !== "string") throw fail('"library.baseUrl" is required when "library" is given.');
    if (!/^https:\/\//.test(library.baseUrl)) throw fail('"library.baseUrl" must be an https:// address.');
    if (type === "primo") {
      for (const key of ["vid", "institutionName"]) {
        if (typeof library[key] !== "string") throw fail(`"library.${key}" is required for a Primo library ("type": "primo", the default).`);
      }
    }
  }
  if (profile.studySpaces !== undefined) {
    const spaces = profile.studySpaces as Record<string, unknown> | null;
    if (!spaces || typeof spaces !== "object" || spaces.type !== "libcal") throw fail('"studySpaces.type" must be "libcal".');
    if (typeof spaces.baseUrl !== "string" || !/^https:\/\//.test(spaces.baseUrl)) throw fail('"studySpaces.baseUrl" must be an https:// address.');
    const locations = spaces.locations;
    if (!Array.isArray(locations) || !locations.every((l) => l && typeof l.lid === "number" && typeof l.name === "string" && Array.isArray(l.groups) && l.groups.every((g: { gid?: unknown; name?: unknown }) => typeof g?.gid === "number" && typeof g?.name === "string"))) {
      throw fail('"studySpaces.locations" must be a list of { lid, name, groups: [{ gid, name }] }.');
    }
  }
  if (profile.timetable !== undefined) {
    const timetable = profile.timetable as Record<string, unknown> | null;
    if (!timetable || typeof timetable !== "object" || Array.isArray(timetable)) throw fail('"timetable" must be an object.');
    if (timetable.help !== undefined && typeof timetable.help !== "string") throw fail('"timetable.help" must be text.');
    if (timetable.url !== undefined && (typeof timetable.url !== "string" || !/^https:\/\//.test(timetable.url))) throw fail('"timetable.url" must be an https:// address.');
  }
  if (profile.egressHosts !== undefined && !(Array.isArray(profile.egressHosts) && profile.egressHosts.every((h) => typeof h === "string"))) {
    throw fail('"egressHosts" must be a list of domains.');
  }
  return profile as unknown as UniversityProfile;
}

/** The chosen profile (UNICOSM_PROFILE, default "ucl"). */
export function loadProfile(id = process.env.UNICOSM_PROFILE?.trim() || DEFAULT_PROFILE): LoadedProfile {
  const file = profileFile(id);
  if (!file || !fs.existsSync(file)) {
    throw new Error(`University profile "${id}" was not found in ${userProfilesDir()} or ${builtInProfilesDir()}. Run \`unicosm setup\` to choose one.`);
  }
  const parsed = validateProfile(JSON.parse(fs.readFileSync(file, "utf8")), file);
  return { ...parsed, id, file };
}

/** Built-in and your own profiles, by name. */
export function listProfiles(): Array<{ id: string; name: string; builtIn: boolean }> {
  const found = new Map<string, { id: string; name: string; builtIn: boolean }>();
  for (const [dir, builtIn] of [[builtInProfilesDir(), true], [userProfilesDir(), false]] as const) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith(".json")) continue;
      const id = entry.slice(0, -5);
      try {
        const profile = validateProfile(JSON.parse(fs.readFileSync(path.join(dir, entry), "utf8")), entry);
        found.set(id, { id, name: profile.name, builtIn });
      } catch {
        // A broken file is reported when it is actually chosen.
      }
    }
  }
  return [...found.values()].sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
}

/** Write one of your own profiles. Returns its file. */
export function saveUserProfile(id: string, profile: UniversityProfile): string {
  validateProfile(profile, id);
  fs.mkdirSync(userProfilesDir(), { recursive: true });
  const file = path.join(userProfilesDir(), `${id}.json`);
  fs.writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`);
  return file;
}

/** A short id for a profile name ("King's College London" -> "kings-college-london"). */
export function profileIdFor(name: string): string {
  return name.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "my-university";
}
