import * as z from "zod/v4";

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

/** Moodle's note that it skipped an activity (an unknown or broken check, an activity not in the course). */
export interface RawUpdateWarning {
  item?: string;
  itemid?: number;
  warningcode?: string;
  message?: string;
}

export interface UpdateCheck {
  instances: RawUpdateInstance[];
  warnings: RawUpdateWarning[];
}

/** Read Moodle's answer strictly: anything without an instances list is not an answer. */
export function updateCheckFrom(value: unknown): UpdateCheck {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  if (!record || !Array.isArray(record.instances)) throw new Error("Moodle's update check answered without a list of activities.");
  return {
    instances: record.instances as RawUpdateInstance[],
    warnings: Array.isArray(record.warnings) ? (record.warnings as RawUpdateWarning[]) : [],
  };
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
  /** How many more changed files there are than are named. */
  moreFiles?: number;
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
  /** The course's activities visible to the student, from the outline (one request), and any sections that didn't load. */
  modules(courseId: number): Promise<{ modules: ChangeModule[]; missingSections?: number[] | undefined }>;
  /** Moodle's update check for these activities (one request). */
  checkUpdates(courseId: number, moduleIds: number[], sinceSeconds: number): Promise<UpdateCheck>;
  /** Errors that mean the whole sign-in is broken, not one course: they end the call. */
  isFatal(error: unknown): boolean;
  /** Errors of the connection (timeout, network, HTTP 5xx), not of Moodle: never blamed on an activity type. */
  isTransient?(error: unknown): boolean;
  /** Most Moodle requests in one call (the Worker's per-call limit); a computer has none. */
  maxRequests?: number | undefined;
  /** Requests actually sent so far, retries and the course list included; without it, calls are counted. */
  requestsMade?(): number;
  budgetMs?: number | undefined;
  now?: () => number;
}

/**
 * The student's own activity in an activity (their completion, submissions,
 * attempts, tracks, ratings, comments) is not news to them, so it is left out.
 * Some names mean different things per activity type (a lesson's "answers"
 * are its edited content; a choice's are the student's own), so those are
 * listed per type, from each module's check_updates_since in Moodle 4.5.
 */
const OWN_ACTIVITY = new Set([
  "completion", "outcomes", "ratings", "comments", "submissions", "attempts", "responses",
  "attemptsfinished", "attemptsunfinished", "tracks", "questionattempts", "pagesviewed", "timers",
]);
const OWN_ACTIVITY_BY_TYPE: Record<string, Set<string>> = {
  choice: new Set(["answers"]),
  feedback: new Set(["answers"]),
  survey: new Set(["answers"]),
};
const isOwnActivity = (type: string | undefined, name: string) => OWN_ACTIVITY.has(name) || (type !== undefined && (OWN_ACTIVITY_BY_TYPE[type]?.has(name) ?? false));

const LABELS: Record<string, string> = {
  configuration: "added, or its settings or description changed",
  // Moodle marks these when a submission or a grading time changes, so it isn't proof a mark is out.
  gradeitems: "grading record updated (a mark may be out: check moodle_course_grades)",
  grades: "grading record updated (a mark may be out: check moodle_course_grades)", // the assignment's own name
  discussions: "new or updated forum discussions",
  introfiles: "files in the description added or changed",
  contentfiles: "files added or changed",
};

export const CHANGES_NOTES = [
  "From Moodle's own record of what changed (core_course_check_updates). Nothing is stored between calls.",
  "Your own activity (completion, submissions, attempts, tracks, your choice and feedback answers) is left out; forum discussion updates don't say who posted, so they may include yours. \"added, or its settings or description changed\" can't tell a new activity from an edited one; dates show the current Opens/Due/Closes dates. A grading record update can also mean a submission: check moodle_course_grades before saying a mark is out.",
  "Courses that ended more than 60 days before the date are not checked unless you pass their courseIds (moodle_courses lists them). Read the announcements forum with moodle_announcements and files with moodle_resources.",
] as const;

const DEFAULT_MAX_REQUESTS = Infinity;
const MAX_FILES = 20;
/** A course that ended this long before the date may still release marks, so it is still checked. */
const ENDED_GRACE_SECONDS = 60 * 86_400;
const DEFAULT_BUDGET_MS = 55_000;

/** Turn Moodle's answer for one course into named changes, dropping the student's own activity. */
export function describeChanges(instances: RawUpdateInstance[], modules: ChangeModule[], sinceSeconds: number): ActivityChange[] {
  const byId = new Map(modules.map((module) => [module.id, module]));
  const out: ActivityChange[] = [];
  for (const instance of instances) {
    if (instance.contextlevel !== "module") continue;
    const module = byId.get(instance.id);
    if (!module) continue; // not visible to the student in the outline
    const kinds = (instance.updates ?? []).filter((update) => !isOwnActivity(module.type, update.name));
    if (kinds.length === 0) continue;
    const changed = [...new Set(kinds.map((update) => LABELS[update.name] ?? (update.name.endsWith("files") ? "files added or changed" : update.name)))];
    const settings = kinds.find((update) => update.name === "configuration" && typeof update.timeupdated === "number");
    // The outline lists an activity's own files (not those in its description), so only a change there names them.
    const wantsFiles = kinds.some((update) => update.name.endsWith("files") && update.name !== "introfiles");
    const newFiles = wantsFiles && module.files
      ? module.files
        .filter((file) => !(module.type === "page" && file.name === "index.html")) // Moodle's generated copy of the page
        .filter((file) => Math.max(file.created ?? 0, file.modified ?? 0) > sinceSeconds)
        .map((file) => file.name)
      : [];
    const files = newFiles.slice(0, MAX_FILES);
    const link = safeLink(module.url);
    out.push({
      moduleId: module.id,
      name: module.name,
      type: module.type,
      ...(module.sectionName || module.sectionNumber !== undefined
        ? { section: module.sectionName || `Section ${module.sectionNumber}` }
        : {}),
      ...(link ? { url: link } : {}),
      changed,
      ...(settings ? { updatedAt: new Date((settings.timeupdated as number) * 1000).toISOString() } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(newFiles.length > files.length ? { moreFiles: newFiles.length - files.length } : {}),
      ...(module.dates && module.dates.length > 0 ? { dates: module.dates } : {}),
    });
  }
  return out.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

/** An activity link, only when it is an ordinary web address carrying no key, token or session. */
export function safeLink(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    for (const key of parsed.searchParams.keys()) if (/token|sesskey|key|sig|signature|auth|session|hash/i.test(key)) return undefined;
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/** Moodle's error text, without addresses' query strings or anything that looks like a key, for the answer. */
export function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/g, "$1")
    // A token is a long run of letters and digits; a PHP class name (no digits) stays readable.
    .replace(/\b(?=[A-Za-z_-]*\d)(?=\d*[A-Za-z])[A-Za-z0-9_-]{20,}\b/g, "[hidden]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** Check each chosen course, within the time and request budget, and collect what changed. */
export async function collectChanges(deps: ChangesDeps, input: ChangesInput) {
  const now = deps.now ?? Date.now;
  const started = now();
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
    // Past years' courses stay enrolled. One that ended well before the date has nothing new worth checking;
    // one that ended shortly before may still release marks.
    const cutoff = sinceSeconds - ENDED_GRACE_SECONDS;
    targets = enrolled.filter((course) => !(typeof course.endDate === "number" && course.endDate > 0 && course.endDate < cutoff));
    endedSkipped = enrolled.length - targets.length;
  }

  const maxRequests = deps.maxRequests ?? DEFAULT_MAX_REQUESTS;
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  let counted = 0;
  const used = () => (deps.requestsMade ? deps.requestsMade() : counted);
  const outOfBudget = (needed: number) => now() - started > budgetMs || used() + needed > maxRequests;
  const transient = (error: unknown) => deps.isTransient?.(error) ?? false;
  /** Activity types whose update check fails in Moodle itself: left out once found. */
  const brokenTypes = new Map<string, { type: string; reason: string; courses: string[] }>();
  const partial: Array<{ courseId: number; shortname: string; missingSections: number[] }> = [];
  const warned: Array<{ courseId: number; shortname: string; warning: string; activities: Array<{ moduleId: number; name?: string; type?: string }> }> = [];
  const noteWarnings = (course: CourseInfo, warnings: RawUpdateWarning[], modules: ChangeModule[]) => {
    for (const warning of warnings) {
      const code = String(warning.warningcode ?? "unknown").slice(0, 60);
      if (code === "nonuservisible") continue; // hidden from the student: nothing to report
      const entry = warned.find((w) => w.courseId === course.id && w.warning === code)
        ?? warned[warned.push({ courseId: course.id, shortname: course.shortname, warning: code, activities: [] }) - 1]!;
      if (typeof warning.itemid === "number" && entry.activities.length < 20) {
        const module = modules.find((m) => m.id === warning.itemid);
        entry.activities.push({ moduleId: warning.itemid, ...(module ? { name: module.name, type: module.type } : {}) });
      }
    }
  };
  const courses: Array<{ courseId: number; shortname: string; fullname: string; changes: ActivityChange[] }> = [];
  const notChecked: Array<{ courseId: number; shortname: string }> = [];
  const failed: Array<{ courseId: number; shortname: string; reason: string }> = [];
  let checked = 0;
  let listed = 0;
  let found = 0;
  const cut: string[] = [];

  for (const course of targets) {
    if (outOfBudget(2)) {
      notChecked.push({ courseId: course.id, shortname: course.shortname });
      continue;
    }
    let changes: ActivityChange[];
    try {
      counted += 1;
      const outline = await deps.modules(course.id);
      const modules = outline.modules;
      if (outline.missingSections && outline.missingSections.length > 0) {
        partial.push({ courseId: course.id, shortname: course.shortname, missingSections: outline.missingSections });
      }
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
          counted += 1;
          const answer = await deps.checkUpdates(course.id, ids, sinceSeconds);
          instances = answer.instances;
          noteWarnings(course, answer.warnings, modules);
        } catch (error) {
          // A connection problem, or a course with one type: nothing to learn by asking type by type.
          if (deps.isFatal(error) || transient(error) || byType.size < 2) throw error;
          if (outOfBudget(byType.size)) {
            notChecked.push({ courseId: course.id, shortname: course.shortname });
            continue;
          }
          const typeFailures: Array<{ type: string; reason: string }> = [];
          let ranOut = false;
          for (const [type, typeIds] of byType) {
            if (outOfBudget(1)) { ranOut = true; break; }
            try {
              counted += 1;
              const answer = await deps.checkUpdates(course.id, typeIds, sinceSeconds);
              instances.push(...answer.instances);
              noteWarnings(course, answer.warnings, modules);
            } catch (typeError) {
              if (deps.isFatal(typeError) || transient(typeError)) throw typeError;
              typeFailures.push({ type, reason: reasonOf(typeError) });
            }
          }
          if (ranOut) {
            notChecked.push({ courseId: course.id, shortname: course.shortname });
            continue;
          }
          // Every type failing is the course, not a type: report the course and keep the types for others.
          if (typeFailures.length === byType.size) throw error;
          for (const { type, reason } of typeFailures) brokenTypes.set(type, { type, reason, courses: [course.shortname] });
        }
      }
      changes = describeChanges(instances, modules, sinceSeconds);
    } catch (error) {
      if (deps.isFatal(error)) throw error;
      const reason = reasonOf(error);
      // The same refusal in the first courses tried, with none checked: Moodle refuses the check itself.
      if (checked === 0 && failed.length >= 1 && failed.every((f) => f.reason === reason)) {
        throw new Error(`Moodle refused the update check in every course tried (${failed.length + 1}): ${reason}`);
      }
      failed.push({ courseId: course.id, shortname: course.shortname, reason });
      continue;
    }
    checked += 1;
    if (changes.length === 0) continue;
    found += changes.length;
    const room = input.limit - listed;
    const kept = changes.slice(0, Math.max(0, room));
    if (kept.length < changes.length) cut.push(course.shortname);
    if (kept.length === 0) continue;
    listed += kept.length;
    courses.push({ courseId: course.id, shortname: course.shortname, fullname: course.fullname, changes: kept });
  }

  return {
    since: new Date(sinceSeconds * 1000).toISOString(),
    checkedCourses: checked,
    totalCourses: targets.length,
    ...(endedSkipped > 0 ? { endedCoursesNotChecked: endedSkipped } : {}),
    changeCount: listed,
    ...(found > listed ? { changesFound: found } : {}),
    courses,
    ...(cut.length > 0
      ? { truncated: `Only the first ${input.limit} of ${found} changes are listed; some or all changes in ${cut.join(", ")} are left out. Pass courseIds or a later date for the rest.` }
      : {}),
    ...(notChecked.length > 0 || failed.length > 0 || brokenTypes.size > 0 || warned.length > 0 || partial.length > 0
      ? {
          incomplete: {
            ...(notChecked.length > 0 ? { notChecked, reason: "Time or request budget reached; pass courseIds to check these." } : {}),
            ...(failed.length > 0 ? { failed } : {}),
            ...(partial.length > 0
              ? { partialCourses: partial, partialNote: "These course sections didn't load, so their activities weren't checked." }
              : {}),
            ...(brokenTypes.size > 0
              ? {
                  typesNotChecked: [...brokenTypes.values()].map((broken) => ({
                    ...broken,
                    note: `Moodle's own update check fails for "${broken.type}" activities, so changes in them are not listed. Open those activities to check them.`,
                  })),
                }
              : {}),
            ...(warned.length > 0
              ? { skippedByMoodle: warned, skippedNote: "Moodle skipped these activities in its update check (the code is Moodle's reason), so changes in them may be missing." }
              : {}),
          },
        }
      : {}),
    notes: [...CHANGES_NOTES],
  };
}

export const MOODLE_CHANGES_DESCRIPTION =
  "What changed on Moodle since a date, across the student's current courses in one call: new or edited activities, added or changed files (with names), new forum discussions and grading updates, each with course, section, module ID, link and current Opens/Due/Closes dates. Use it for \"what's new on Moodle?\" or \"what changed this week?\". Pass since (a date like 2026-12-10, read as the start of that day in the university's time zone, or a time with Z or an offset) or sinceDays (default 7); since wins when both are given. Courses that ended more than 60 days before the date are skipped unless named in courseIds. File names are listed with the Moodle app sign-in, not with the browser sign-in. The student's own activity (completion, submissions, attempts) is left out. A course, or an activity type, that could not be checked is listed under incomplete with Moodle's reason. Read-only; nothing is stored between calls.";

const MAX_DAYS_BACK = 366;
const FUTURE_SLACK_MS = 5 * 60_000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Milliseconds a time zone is ahead of UTC at an instant. */
function zoneOffsetMs(atMs: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(atMs))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<string, number>;
  return Date.UTC(parts.year as number, (parts.month as number) - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(atMs / 1000) * 1000;
}

/** Midnight at the start of a calendar day in a time zone. */
export function startOfDayIn(year: number, month: number, day: number, timeZone: string): number {
  const utcMidnight = Date.UTC(year, month - 1, day);
  let guess = utcMidnight - zoneOffsetMs(utcMidnight, timeZone);
  guess = utcMidnight - zoneOffsetMs(guess, timeZone); // again, in case the offset changes that night
  return guess;
}

/**
 * The time to look back to, from the tool's since or sinceDays. since is a
 * date (the start of that day in the university's time zone) or a full ISO
 * time with Z or an offset; anything looser is refused rather than guessed.
 */
export function changesSince(args: { since?: string | undefined; sinceDays?: number | undefined }, nowMs = Date.now(), timeZone = "UTC"): number {
  if (args.since !== undefined) {
    const text = args.since.trim();
    const day = DATE_ONLY.exec(text);
    let parsed = Number.NaN;
    if (day) {
      const [year, month, date] = [Number(day[1]), Number(day[2]), Number(day[3])];
      const check = new Date(Date.UTC(year, month - 1, date));
      if (check.getUTCMonth() === month - 1 && check.getUTCDate() === date) parsed = startOfDayIn(year, month, date, timeZone);
    } else if (DATE_TIME.test(text)) {
      parsed = Date.parse(text);
    }
    if (Number.isNaN(parsed)) {
      throw new Error(`since must be a date like 2026-12-10 (the start of that day, ${timeZone}) or a time with Z or an offset, like 2026-12-10T09:00:00Z; got "${text.slice(0, 40)}".`);
    }
    if (parsed > nowMs + FUTURE_SLACK_MS) throw new Error("since is in the future.");
    if (parsed < nowMs - MAX_DAYS_BACK * 86_400_000) throw new Error(`since can be at most ${MAX_DAYS_BACK} days ago.`);
    return parsed;
  }
  return nowMs - (args.sinceDays ?? 7) * 86_400_000;
}

/** The tool's input, shared by the computer's and the relay's registrations. */
export const MOODLE_CHANGES_INPUT = {
  since: z.string().trim().min(4).max(40).optional(),
  sinceDays: z.number().int().min(1).max(120).default(7),
  courseIds: z.array(z.number().int().positive()).min(1).max(30).optional(),
  limit: z.number().int().min(1).max(200).default(60),
};
