/**
 * "What changed on Moodle since …": Moodle's own core_course_check_updates
 * (read-only, on the Moodle app service) says which of the listed activities
 * changed after a time. Nothing is stored between calls; the assistant passes
 * the date. Both Moodle transports use this with their own calls.
 *
 * It asks for an explicit list of activities rather than
 * core_course_get_updates_since (every activity), because one plugin's broken
 * update check fails the whole course (UCL's Open Forum, mod_hsuforum, did in
 * December 2026). When a course fails, each activity type is asked on its
 * own, and a type that fails is named and left out for the rest of the call.
 */

/** One activity in Moodle's answer: its course module ID and what changed. */
export interface RawUpdateInstance {
  contextlevel: string;
  id: number;
  updates: Array<{ name: string; timeupdated?: number; itemids?: number[] }>;
}

/** What the course outline says about an activity, to name a change. */
export interface ChangeModule {
  id: number;
  name: string;
  type: string;
  url?: string | undefined;
  sectionNumber?: number | undefined;
  sectionName?: string | undefined;
  dates?: string[] | undefined;
  /** Files of the activity with Moodle's times (seconds), when the transport has them. */
  files?: Array<{ name: string; created?: number | undefined; modified?: number | undefined }> | undefined;
}

export interface ActivityChange {
  moduleId: number;
  name: string;
  type: string;
  section?: string;
  url?: string;
  changed: string[];
  /** When Moodle says the activity's settings last changed (ISO), if it did after `since`. */
  updatedAt?: string;
  files?: string[];
  dates?: string[];
}

export interface CourseInfo {
  id: number;
  shortname: string;
  fullname: string;
  startDate?: number | undefined;
  endDate?: number | undefined;
}

export interface ChangesInput {
  sinceMs: number;
  courseIds?: number[] | undefined;
  limit: number;
}

export interface ChangesDeps {
  courses(): Promise<CourseInfo[]>;
  /** The course's activities visible to the student, from the outline (one request). */
  modules(courseId: number): Promise<ChangeModule[]>;
  /** Moodle's update check for these activities (one request). */
  checkUpdates(courseId: number, moduleIds: number[], sinceSeconds: number): Promise<RawUpdateInstance[]>;
  /** Errors that mean the whole sign-in is broken, not one course: they end the call. */
  isFatal(error: unknown): boolean;
  /** Most Moodle requests in one call (the Worker's per-call limit); a computer has none. */
  maxRequests?: number | undefined;
  budgetMs?: number | undefined;
  now?: () => number;
}

/**
 * The student's own activity in an activity (their completion, submissions,
 * attempts, ratings, comments) is not news to them, so it is left out.
 */
const OWN_ACTIVITY = new Set(["completion", "outcomes", "ratings", "comments", "submissions", "attempts", "responses", "answers"]);

const LABELS: Record<string, string> = {
  configuration: "added, or its settings or description changed",
  gradeitems: "your grade changed",
  grades: "your grade changed", // the assignment's own name for the student's grade
  discussions: "new or updated forum discussions",
  introfiles: "files in the description added or changed",
  contentfiles: "files added or changed",
};

export const CHANGES_NOTES = [
  "From Moodle's own record of what changed (core_course_check_updates). Nothing is stored between calls.",
  "Your own activity (completion, submissions, attempts, posts) is left out. \"added, or its settings or description changed\" can't tell a new activity from an edited one; dates show the current Opens/Due/Closes dates.",
  "Courses that ended before the date are not checked unless you pass their courseIds. Read the announcements forum with moodle_announcements and files with moodle_resources.",
] as const;

const DEFAULT_MAX_REQUESTS = Infinity;
const DEFAULT_BUDGET_MS = 55_000;

/** Turn Moodle's answer for one course into named changes, dropping the student's own activity. */
export function describeChanges(instances: RawUpdateInstance[], modules: ChangeModule[], sinceSeconds: number): ActivityChange[] {
  const byId = new Map(modules.map((module) => [module.id, module]));
  const out: ActivityChange[] = [];
  for (const instance of instances) {
    if (instance.contextlevel !== "module") continue;
    const kinds = instance.updates.filter((update) => !OWN_ACTIVITY.has(update.name));
    if (kinds.length === 0) continue;
    const module = byId.get(instance.id);
    if (!module) continue; // not visible to the student in the outline
    const changed = [...new Set(kinds.map((update) => LABELS[update.name] ?? (update.name.endsWith("files") ? "files added or changed" : update.name)))];
    const settings = kinds.find((update) => update.name === "configuration" && typeof update.timeupdated === "number");
    const wantsFiles = kinds.some((update) => update.name.endsWith("files"));
    const files = wantsFiles && module.files
      ? module.files.filter((file) => Math.max(file.created ?? 0, file.modified ?? 0) > sinceSeconds).map((file) => file.name).slice(0, 20)
      : [];
    out.push({
      moduleId: module.id,
      name: module.name,
      type: module.type,
      ...(module.sectionName || module.sectionNumber !== undefined
        ? { section: module.sectionName || `Section ${module.sectionNumber}` }
        : {}),
      ...(module.url ? { url: module.url } : {}),
      changed,
      ...(settings ? { updatedAt: new Date((settings.timeupdated as number) * 1000).toISOString() } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(module.dates && module.dates.length > 0 ? { dates: module.dates } : {}),
    });
  }
  return out.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 200);

/** Check each chosen course, within the time and request budget, and collect what changed. */
export async function collectChanges(deps: ChangesDeps, input: ChangesInput) {
  const now = deps.now ?? Date.now;
  const sinceSeconds = Math.floor(input.sinceMs / 1000);
  const enrolled = await deps.courses();
  let targets: CourseInfo[];
  let endedSkipped = 0;
  if (input.courseIds && input.courseIds.length > 0) {
    const known = new Set(enrolled.map((course) => course.id));
    const unknown = input.courseIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(`Not enrolled Moodle courses: ${unknown.join(", ")}. Call moodle_courses for valid course IDs, or omit courseIds to check current courses.`);
    }
    const wanted = new Set(input.courseIds);
    targets = enrolled.filter((course) => wanted.has(course.id));
  } else {
    // Past years' courses stay enrolled; one that ended before the date has nothing new worth checking.
    targets = enrolled.filter((course) => !(typeof course.endDate === "number" && course.endDate > 0 && course.endDate < sinceSeconds));
    endedSkipped = enrolled.length - targets.length;
  }

  const started = now();
  const maxRequests = deps.maxRequests ?? DEFAULT_MAX_REQUESTS;
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  let requests = 0;
  const outOfBudget = (needed: number) => now() - started > budgetMs || requests + needed > maxRequests;
  /** Activity types whose update check fails in Moodle itself: left out once found. */
  const brokenTypes = new Map<string, { type: string; reason: string; courses: string[] }>();
  const courses: Array<{ courseId: number; shortname: string; fullname: string; changes: ActivityChange[] }> = [];
  const notChecked: Array<{ courseId: number; shortname: string }> = [];
  const failed: Array<{ courseId: number; shortname: string; reason: string }> = [];
  let checked = 0;
  let total = 0;
  let truncated = false;

  for (const course of targets) {
    if (outOfBudget(2)) {
      notChecked.push({ courseId: course.id, shortname: course.shortname });
      continue;
    }
    let changes: ActivityChange[];
    try {
      requests += 1;
      const modules = await deps.modules(course.id);
      const byType = new Map<string, number[]>();
      for (const module of modules) {
        if (module.type === "label") continue; // text on the course page: no updates of its own
        const broken = brokenTypes.get(module.type);
        if (broken) { if (!broken.courses.includes(course.shortname)) broken.courses.push(course.shortname); continue; }
        byType.set(module.type, [...(byType.get(module.type) ?? []), module.id]);
      }
      const ids = [...byType.values()].flat();
      let instances: RawUpdateInstance[] = [];
      if (ids.length > 0) {
        try {
          requests += 1;
          instances = await deps.checkUpdates(course.id, ids, sinceSeconds);
        } catch (error) {
          if (deps.isFatal(error)) throw error;
          // One type's update check can fail the whole list: ask type by type.
          if (outOfBudget(byType.size)) throw error;
          const typeFailures: Array<{ type: string; reason: string }> = [];
          for (const [type, typeIds] of byType) {
            try {
              requests += 1;
              instances.push(...await deps.checkUpdates(course.id, typeIds, sinceSeconds));
            } catch (typeError) {
              if (deps.isFatal(typeError)) throw typeError;
              typeFailures.push({ type, reason: reasonOf(typeError) });
            }
          }
          // Every type failing is the course, not a type: report the course and keep the types for others.
          if (typeFailures.length === byType.size) throw error;
          for (const { type, reason } of typeFailures) brokenTypes.set(type, { type, reason, courses: [course.shortname] });
        }
      }
      changes = describeChanges(instances, modules, sinceSeconds);
    } catch (error) {
      if (deps.isFatal(error)) throw error;
      failed.push({ courseId: course.id, shortname: course.shortname, reason: reasonOf(error) });
      continue;
    }
    checked += 1;
    if (changes.length === 0) continue;
    const room = input.limit - total;
    if (room <= 0) { truncated = true; continue; }
    if (changes.length > room) truncated = true;
    const kept = changes.slice(0, room);
    total += kept.length;
    courses.push({ courseId: course.id, shortname: course.shortname, fullname: course.fullname, changes: kept });
  }

  return {
    since: new Date(sinceSeconds * 1000).toISOString(),
    checkedCourses: checked,
    totalCourses: targets.length,
    ...(endedSkipped > 0 ? { endedCoursesNotChecked: endedSkipped } : {}),
    changeCount: total,
    courses,
    ...(truncated ? { truncated: `Only the first ${input.limit} changes are listed; pass courseIds or a later date for the rest.` } : {}),
    ...(notChecked.length > 0 || failed.length > 0 || brokenTypes.size > 0
      ? {
          incomplete: {
            ...(notChecked.length > 0 ? { notChecked, reason: "Time or request budget reached; pass courseIds to check these." } : {}),
            ...(failed.length > 0 ? { failed } : {}),
            ...(brokenTypes.size > 0
              ? {
                  typesNotChecked: [...brokenTypes.values()].map((broken) => ({
                    ...broken,
                    note: `Moodle's own update check fails for "${broken.type}" activities, so changes in them are not listed. Open those activities to check them.`,
                  })),
                }
              : {}),
          },
        }
      : {}),
    notes: [...CHANGES_NOTES],
  };
}

export const MOODLE_CHANGES_DESCRIPTION =
  "What changed on Moodle since a date, across the student's current courses in one call: new or edited activities, added or changed files (with names), new forum discussions and released grades, each with course, section, module ID, link and current Opens/Due/Closes dates. Use it for \"what's new on Moodle?\" or \"what changed this week?\". Pass since (an ISO date or time) or sinceDays (default 7). Courses that ended before the date are skipped unless named in courseIds. The student's own activity (completion, submissions, attempts) is left out. A course, or an activity type, that could not be checked is listed under incomplete with Moodle's reason. Read-only; nothing is stored between calls.";

const MAX_DAYS_BACK = 366;

/** The time to look back to, from the tool's since (ISO) or sinceDays. */
export function changesSince(args: { since?: string | undefined; sinceDays?: number | undefined }, nowMs = Date.now()): number {
  if (args.since !== undefined) {
    const parsed = Date.parse(args.since);
    if (Number.isNaN(parsed)) throw new Error(`since must be an ISO date or time, like 2026-12-10 or 2026-12-10T09:00:00Z; got "${String(args.since).slice(0, 40)}".`);
    if (parsed > nowMs) throw new Error("since is in the future.");
    if (parsed < nowMs - MAX_DAYS_BACK * 86_400_000) throw new Error(`since can be at most ${MAX_DAYS_BACK} days ago.`);
    return parsed;
  }
  return nowMs - (args.sinceDays ?? 7) * 86_400_000;
}
