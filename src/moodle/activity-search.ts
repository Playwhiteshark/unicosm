/**
 * Pure helpers for activity completion state and cross-course activity search.
 *
 * Completion comes from data Moodle already gives the connector:
 * - `core_courseformat_get_state` cm entries carry `istrackeduser` for every
 *   activity, plus `completionstate` (0 incomplete, 1 complete, 2 complete-pass,
 *   3 complete-fail) and, from Moodle 4.3, `isoverallcomplete` only when
 *   completion is enabled for that activity (verified on UCL Moodle, Dec 2026);
 * - rendered course/section pages show the same state as completion badges
 *   ("Done: View", "To do: Make a submission", "Failed: ...") or a manual
 *   "Mark as done" / "Done" toggle, used when the data endpoint is blocked.
 *
 * Completion is only meaningful when the teacher enabled tracking: "not-tracked"
 * does not mean "not done". For external tools (LTI) Moodle completion may only
 * record that the link was opened, not that the work inside the tool was done.
 */

export type CompletionStateName =
  | "incomplete"
  | "complete"
  | "complete-pass"
  | "complete-fail"
  | "not-tracked"
  | "unknown";

export interface ActivityCompletion {
  tracked: boolean | null;
  state: CompletionStateName;
  /** Moodle's own wording when read from the rendered page, e.g. "Done: View". */
  conditions?: string[] | undefined;
  source: "course-state" | "rendered-page" | "none";
}

export interface RawStateCompletion {
  istrackeduser?: boolean | undefined;
  completionstate?: number | undefined;
  isoverallcomplete?: boolean | undefined;
}

const MAX_CONDITIONS = 8;
const MAX_CONDITION_CHARS = 200;

/** Read the completion fields of one `core_courseformat_get_state` cm entry. */
export function rawStateCompletion(module: Record<string, unknown>): RawStateCompletion | undefined {
  const tracked = booleanish(module.istrackeduser);
  const stateValue = module.completionstate;
  const state = typeof stateValue === "number" && Number.isFinite(stateValue)
    ? stateValue
    : typeof stateValue === "string" && /^\d+$/.test(stateValue)
      ? Number(stateValue)
      : undefined;
  const overall = booleanish(module.isoverallcomplete);
  if (tracked === undefined && state === undefined && overall === undefined) return undefined;
  return {
    ...(tracked !== undefined ? { istrackeduser: tracked } : {}),
    ...(state !== undefined ? { completionstate: state } : {}),
    ...(overall !== undefined ? { isoverallcomplete: overall } : {}),
  };
}

/**
 * Map course-state completion fields to a completion result.
 *
 * `courseHasCompletionData` says whether any activity in the same payload had
 * completion fields. If it did, an activity without them has no tracking; if
 * none did, the payload simply does not carry completion and the answer is
 * "unknown", never "incomplete".
 */
export function completionFromState(
  raw: RawStateCompletion | undefined,
  courseHasCompletionData: boolean,
): ActivityCompletion {
  if (!raw) {
    return courseHasCompletionData
      ? { tracked: false, state: "not-tracked", source: "course-state" }
      : { tracked: null, state: "unknown", source: "none" };
  }
  if (raw.istrackeduser === false) return { tracked: false, state: "not-tracked", source: "course-state" };
  const state = raw.completionstate;
  if (state === 2) return { tracked: true, state: "complete-pass", source: "course-state" };
  if (state === 3) return { tracked: true, state: "complete-fail", source: "course-state" };
  if (raw.isoverallcomplete === true || state === 1) return { tracked: true, state: "complete", source: "course-state" };
  if (state === 0 || raw.isoverallcomplete === false) return { tracked: true, state: "incomplete", source: "course-state" };
  // Moodle exports completionstate only for activities with completion enabled;
  // a tracked student on an activity without it has no tracking for that activity.
  if (raw.istrackeduser === true) return { tracked: false, state: "not-tracked", source: "course-state" };
  return { tracked: null, state: "unknown", source: "course-state" };
}

/** What the in-page extractor reads from one rendered activity's completion area. */
export interface RenderedCompletionSnapshot {
  /** Text of each automatic condition badge or dropdown line ("Done: View"). */
  conditions: string[];
  /** data-toggletype of a manual completion button, if any. */
  manualToggle: string | null;
  /** Visible text of a 4.3+ completion dropdown toggle ("Done", "To do"). */
  dropdownLabel: string | null;
}

export interface RenderedActivityExtras {
  completion: RenderedCompletionSnapshot | null;
  /** Moodle's activity-dates lines as shown, e.g. "Opens: Monday, 1 December 2026, 9:00 AM". */
  dates: string[];
}

/**
 * Runs in the browser page (installed by ACTIVITY_EXTRAS_SHIM). Reads one
 * rendered activity item's dates and completion area. Self-contained: it may
 * not reference anything from this module's scope.
 */
export function extractActivityExtras(item: Element): RenderedActivityExtras {
  const clean = (element: Element | null): string => {
    if (!element) return "";
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll("script, style, .accesshide, .sr-only, .visually-hidden").forEach((node) => node.remove());
    return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  };
  const unique = (values: string[]) => Array.from(new Set(values.filter(Boolean)));

  const datesRegion = item.querySelector('[data-region="activity-dates"]');
  let dates: string[] = [];
  if (datesRegion) {
    const children = Array.from(datesRegion.querySelectorAll(":scope > div, :scope > span, :scope > p"));
    dates = children.length > 0 ? children.map(clean) : [clean(datesRegion)];
  }

  const manual = item.querySelector('[data-action="toggle-manual-completion"]');
  const conditions = unique(Array.from(item.querySelectorAll(
    '[data-region="completionrequirements"] [role="listitem"], .automatic-completion-conditions .badge, .completion-dialog [role="listitem"], .completion-dialog li',
  )).map(clean));
  const dropdown = item.querySelector(
    '[data-region="completion-info"] .dropdown-toggle, .completion-info .dropdown-toggle, .completion-dropdown .dropdown-toggle',
  );
  const dropdownLabel = dropdown ? clean(dropdown) : "";
  const manualToggle = manual?.getAttribute("data-toggletype") ?? null;
  return {
    completion: manualToggle || conditions.length > 0 || dropdownLabel
      ? { conditions: conditions.slice(0, 8), manualToggle, dropdownLabel: dropdownLabel || null }
      : null,
    dates: unique(dates).slice(0, 6),
  };
}

/**
 * Install extractActivityExtras on the page as globalThis.__uclActivityExtras.
 * Evaluate after PAGE_FUNCTION_NAME_SHIM on each newly loaded page.
 */
export const ACTIVITY_EXTRAS_SHIM = `globalThis.__uclActivityExtras = (${extractActivityExtras.toString()}); undefined`;

/** Interpret a rendered activity's completion area. */
export function completionFromRendered(snapshot: RenderedCompletionSnapshot | null | undefined): ActivityCompletion | undefined {
  if (!snapshot) return undefined;
  const conditions = snapshot.conditions
    .map((line) => line.replace(/\s+/g, " ").trim().slice(0, MAX_CONDITION_CHARS))
    .filter(Boolean)
    .slice(0, MAX_CONDITIONS);
  const withConditions = (completion: Omit<ActivityCompletion, "source" | "conditions">): ActivityCompletion => ({
    ...completion,
    ...(conditions.length > 0 ? { conditions } : {}),
    source: "rendered-page",
  });

  const toggle = (snapshot.manualToggle ?? "").toLowerCase();
  if (toggle === "manual:undo") return withConditions({ tracked: true, state: "complete" });
  if (toggle === "manual:mark-done") return withConditions({ tracked: true, state: "incomplete" });

  if (conditions.length > 0) {
    const failed = conditions.some((line) => /^failed\b/i.test(line));
    const todo = conditions.some((line) => /^to do\b/i.test(line));
    const done = conditions.filter((line) => /^done\b/i.test(line)).length;
    if (todo) return withConditions({ tracked: true, state: "incomplete" });
    if (failed) return withConditions({ tracked: true, state: "complete-fail" });
    if (done === conditions.length) return withConditions({ tracked: true, state: "complete" });
  }

  const label = (snapshot.dropdownLabel ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  if (/^done\b/.test(label)) return withConditions({ tracked: true, state: "complete" });
  if (/^to do\b/.test(label)) return withConditions({ tracked: true, state: "incomplete" });
  if (conditions.length > 0) return withConditions({ tracked: true, state: "unknown" });
  return undefined;
}

// --- Cross-course activity search -------------------------------------------

export interface SearchableActivity {
  courseId: number;
  courseShortname: string;
  courseName: string;
  sectionNumber: number | undefined;
  sectionName: string;
  moduleId: number;
  name: string;
  type: string;
  url: string | undefined;
  /** Label text or activity description, if the course state carries it. */
  text: string;
  completion: ActivityCompletion;
}

export type ActivityMatchField = "name" | "section" | "text";

export interface ActivityMatch {
  courseId: number;
  courseShortname: string;
  sectionNumber: number | undefined;
  sectionName: string;
  moduleId: number;
  name: string;
  type: string;
  url: string | undefined;
  matchedIn: ActivityMatchField;
  snippet?: string | undefined;
  completion: ActivityCompletion;
  score: number;
}

const SNIPPET_RADIUS = 80;
const MAX_NAME_CHARS = 300;

export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Rank activities against a free-text query. Every query word must appear in
 * one field (the activity name, its section name, or its label/description
 * text); a field match on the name ranks above section, which ranks above text.
 */
export function searchActivities(
  activities: SearchableActivity[],
  query: string,
  options: { modnames?: string[] | undefined; limit: number },
): ActivityMatch[] {
  const phrase = normalizeSearchText(query);
  const words = phrase.split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const modnames = options.modnames?.map((name) => name.toLowerCase());

  const matches: ActivityMatch[] = [];
  for (const activity of activities) {
    if (modnames && modnames.length > 0 && !modnames.includes(activity.type.toLowerCase())) continue;
    const name = normalizeSearchText(activity.name);
    const section = normalizeSearchText(activity.sectionName);
    const text = normalizeSearchText(activity.text);
    const hasAll = (haystack: string) => words.every((word) => haystack.includes(word));

    let score = 0;
    let matchedIn: ActivityMatchField | undefined;
    if (hasAll(name)) {
      matchedIn = "name";
      score = name === phrase ? 100 : name.startsWith(phrase) ? 90 : name.includes(phrase) ? 80 : 60;
    } else if (hasAll(section)) {
      matchedIn = "section";
      score = section.includes(phrase) ? 40 : 30;
    } else if (hasAll(text) || hasAll(`${name} ${section} ${text}`)) {
      matchedIn = "text";
      score = text.includes(phrase) ? 20 : 10;
    }
    if (!matchedIn) continue;
    // Labels are page text rather than things to open; rank them after real activities.
    if (activity.type === "label") score -= 5;

    matches.push({
      courseId: activity.courseId,
      courseShortname: activity.courseShortname,
      sectionNumber: activity.sectionNumber,
      sectionName: activity.sectionName,
      moduleId: activity.moduleId,
      name: activity.name.length > MAX_NAME_CHARS ? `${activity.name.slice(0, MAX_NAME_CHARS - 1)}…` : activity.name,
      type: activity.type,
      url: activity.url,
      matchedIn,
      ...(matchedIn === "text" ? { snippet: snippetAround(activity.text, words) } : {}),
      completion: activity.completion,
      score,
    });
  }

  matches.sort((a, b) =>
    b.score - a.score
    || a.courseShortname.localeCompare(b.courseShortname)
    || (a.sectionNumber ?? 0) - (b.sectionNumber ?? 0)
    || a.moduleId - b.moduleId,
  );
  return matches.slice(0, options.limit);
}

/** A short excerpt of `text` around the first query word, on word boundaries. */
export function snippetAround(text: string, words: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  let index = -1;
  for (const word of words) {
    index = lower.indexOf(word);
    if (index >= 0) break;
  }
  if (index < 0) return flat.slice(0, SNIPPET_RADIUS * 2);
  const start = Math.max(0, index - SNIPPET_RADIUS);
  const end = Math.min(flat.length, index + SNIPPET_RADIUS);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
}

function booleanish(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  if (value === 0 || value === "0" || value === "false") return false;
  return undefined;
}
