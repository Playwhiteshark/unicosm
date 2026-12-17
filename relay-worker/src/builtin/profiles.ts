import euBusinessSchool from "../../../profiles/eu-business-school.json";
import ucl from "../../../profiles/ucl.json";
import type { StudySpacesProfile } from "../../../src/library/study-spaces.js";
import type { SiteChoice } from "./vault.js";

/**
 * University profiles bundled into the Worker. Add a profile by putting its
 * JSON in profiles/ and importing it here. A student can also pick "another
 * Moodle" on the setup page and type its address instead.
 */
export interface WorkerProfile {
  id: string;
  name: string;
  moodleUrl?: string;
  timeZone?: string;
  modules: string[];
  readingListsUrl?: string;
  library?: { type?: string; baseUrl: string; vid?: string; institutionName?: string; tab?: string; scope?: string };
  discoveryUrl?: string;
  unionUrl?: string;
  studySpaces?: StudySpacesProfile;
  /** The Panopto site for lecture recordings, e.g. https://example.cloud.panopto.eu. */
  panoptoUrl?: string;
  /** Where the student copies their timetable's calendar link. */
  timetable?: { help?: string; url?: string };
  /** Path that starts the union site's university sign-in; found on the login page when not set. */
  unionSigninPath?: string;
}

export const BUNDLED_PROFILES: Record<string, Omit<WorkerProfile, "id">> = {
  ucl: { ...(ucl as Omit<WorkerProfile, "id">), unionSigninPath: "/ucl-login/start" },
  "eu-business-school": euBusinessSchool as Omit<WorkerProfile, "id">,
};

type ProfileEnv = { UNICOSM_PROFILE?: string; UNICOSM_PROFILE_JSON?: string; MOODLE_URL?: string; TIME_ZONE?: string };

/**
 * The university this Worker serves. A full profile in the UNICOSM_PROFILE_JSON
 * var wins, then a bundled profile named by UNICOSM_PROFILE, then what the
 * student chose on the setup page, then a bare MOODLE_URL var.
 */
export function resolveProfile(env: ProfileEnv, site: SiteChoice | undefined): WorkerProfile | null {
  let profile: WorkerProfile | null = null;
  if (env.UNICOSM_PROFILE_JSON?.trim()) {
    const parsed = JSON.parse(env.UNICOSM_PROFILE_JSON) as Omit<WorkerProfile, "id">;
    profile = { id: "custom", ...parsed, modules: parsed.modules ?? [] };
  } else {
    const id = env.UNICOSM_PROFILE?.trim() || site?.profileId;
    const bundled = id ? BUNDLED_PROFILES[id] : undefined;
    if (bundled) profile = { id: id!, ...bundled };
  }
  const moodleUrl = profile?.moodleUrl ?? site?.moodleUrl ?? env.MOODLE_URL?.trim();
  if (!profile && !moodleUrl) return null;
  profile ??= { id: "moodle", name: "Moodle", modules: ["timetable"] };
  if (moodleUrl) profile.moodleUrl = moodleUrl.replace(/\/+$/, "");
  profile.timeZone = profile.timeZone ?? site?.timeZone ?? env.TIME_ZONE ?? "UTC";
  return profile;
}

export function moduleOn(profile: WorkerProfile | null, name: string): boolean {
  if (!profile) return false;
  if (!profile.modules.includes(name)) return false;
  if (name === "union") return Boolean(profile.unionUrl);
  if (name === "readinglists") return Boolean(profile.readingListsUrl);
  if (name === "library") return Boolean(profile.library?.baseUrl);
  if (name === "discovery") return Boolean(profile.discoveryUrl);
  if (name === "studyspaces") return Boolean(profile.studySpaces);
  return true;
}
