/**
 * Read-only parsing of Moodle's own "User report" grade page
 * (/grade/report/user/index.php?id=<courseId>) for the signed-in student.
 *
 * Moodle's grade web services (gradereport_user_get_grade_items and friends)
 * are registered for the official mobile service only and are not enabled for
 * browser AJAX, so the connector reads the same rendered report a student sees.
 * The work is split in two:
 *
 * - extractGradeReportSnapshot runs inside the authenticated page and turns the
 *   report table into a plain, serializable snapshot (no parsing decisions);
 * - buildCourseGradeReport is a pure function over that snapshot, so the
 *   interpretation is covered by deterministic fixtures without a browser.
 *
 * The markup contract follows Moodle core grade/report/user (4.1-4.5):
 * table.user-grade; every cell carries a `column-<name>` class; the item-name
 * cell carries `levelN`, plus `category` (category header row), `item` (grade
 * item) or `baggt`/`baggb` (category or course total). Item rows have
 * id="row_<gradeItemId>_<userId>", category rows id="cat_<categoryId>_<userId>",
 * and value cells have headers="cat_<categoryId>_<userId> row_... <column><userId>".
 * Moodle user IDs are parsed only to be discarded; they are never returned.
 */

export const GRADE_REPORT_MAX_ROWS = 400;
export const GRADE_FEEDBACK_MAX_CHARS = 4_000;
const NOTICE_MAX_CHARS = 300;
const NAME_MAX_CHARS = 300;
const VALUE_MAX_CHARS = 200;

export interface GradeReportCellSnapshot {
  /** The `column-<name>` class suffix, e.g. "itemname", "grade", "weight". */
  column: string;
  classes: string[];
  id: string | null;
  headers: string | null;
  /** Visible text split on line breaks, whitespace collapsed, empty lines dropped. */
  lines: string[];
  /** Item-name cells only: the .gradeitemheader (or .rowtitle) text. */
  itemName: string | null;
  /** Item-name cells only: Moodle 4.2+ element type label ("Assignment", "Category total"...). */
  typeLabel: string | null;
  /** Item-name cells only: the item icon's title/alt (activity type or aggregation method). */
  iconTitle: string | null;
  /** Item-name cells only: href of the activity link, when Moodle shows one. */
  link: string | null;
}

export interface GradeReportRowSnapshot {
  classes: string[];
  cells: GradeReportCellSnapshot[];
}

export interface GradeReportPageSnapshot {
  /** Final page path (no query string). */
  path: string;
  title: string;
  tablePresent: boolean;
  headerColumns: string[];
  rows: GradeReportRowSnapshot[];
  totalRowCount: number;
  notices: string[];
}

/**
 * Evaluate in the page before extractGradeReportSnapshot. Under tsx/esbuild
 * (`keepNames`), inner named functions are wrapped in an `__name(...)` helper
 * that does not exist inside the browser page; this defines a no-op for it.
 * The tsc build emits no such helper, so it is harmless there.
 */
export const PAGE_FUNCTION_NAME_SHIM = "globalThis.__name = globalThis.__name || ((fn) => fn); undefined";

/**
 * Runs in the browser page via page.evaluate (after PAGE_FUNCTION_NAME_SHIM).
 * Self-contained by design: it may not reference anything from this module's
 * scope.
 */
export function extractGradeReportSnapshot(maxRows: number): GradeReportPageSnapshot {
  function cellLines(element: Element): string[] {
    const copy = element.cloneNode(true) as Element;
    copy
      .querySelectorAll("script, style, button, .accesshide, .sr-only, .visually-hidden, .action-menu, .dropdown-menu")
      .forEach((node) => node.remove());
    copy.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
    copy.querySelectorAll("p, div, li").forEach((node) => node.append("\n"));
    return (copy.textContent ?? "")
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter((line) => line.length > 0);
  }
  function oneLine(element: Element | null): string | null {
    if (!element) return null;
    const value = cellLines(element).join(" ").trim();
    return value || null;
  }
  function columnOf(element: Element): string {
    for (const name of Array.from(element.classList)) {
      if (name.startsWith("column-")) return name.slice("column-".length);
    }
    return "";
  }

  const table = document.querySelector("table.user-grade");
  const notices = Array.from(
    document.querySelectorAll(".errorbox, #notice, .alert-danger, .alert-warning, .alert-info, [role='alert']"),
  )
    .map((node) => oneLine(node) ?? "")
    .filter((text) => text.length > 0)
    .slice(0, 3);

  if (!table) {
    return {
      path: location.pathname,
      title: document.title,
      tablePresent: false,
      headerColumns: [],
      rows: [],
      totalRowCount: 0,
      notices,
    };
  }

  const headerColumns = Array.from(table.querySelectorAll("thead th"))
    .map((th) => columnOf(th))
    .filter((name) => name.length > 0);

  const allRows = Array.from(table.querySelectorAll("tbody tr"));
  const rows = allRows.slice(0, maxRows).map((tr) => ({
    classes: Array.from(tr.classList),
    cells: Array.from(tr.children).map((cell) => {
      const column = columnOf(cell);
      const isName = column === "itemname";
      const header = isName ? cell.querySelector(".gradeitemheader") : null;
      const icon = isName ? cell.querySelector(".itemicon") : null;
      const anchor = isName ? cell.querySelector<HTMLAnchorElement>("a.gradeitemheader[href]") : null;
      return {
        column,
        classes: Array.from(cell.classList),
        id: cell.id || null,
        headers: cell.getAttribute("headers"),
        lines: cellLines(cell),
        itemName: isName ? oneLine(header ?? cell.querySelector(".rowtitle")) : null,
        typeLabel: isName ? oneLine(cell.querySelector(".text-uppercase.small")) : null,
        iconTitle: icon ? icon.getAttribute("title") || icon.getAttribute("alt") || icon.getAttribute("aria-label") : null,
        link: anchor ? anchor.href : null,
      };
    }),
  }));

  return {
    path: location.pathname,
    title: document.title,
    tablePresent: true,
    headerColumns,
    rows,
    totalRowCount: allRows.length,
    notices,
  };
}

export type GradeState =
  /** A numeric grade is shown (this includes an actual 0). */
  | "graded"
  /** A non-numeric grade is shown, such as a scale value or letter. */
  | "graded-text"
  /** Moodle shows "-": not graded yet, or graded but not released/hidden from the student. */
  | "not-shown"
  /** Moodle shows "Submitted on <date>" because the grade is hidden until a later date. */
  | "hidden-until-release"
  /** Moodle shows "Error" because the item needs regrading. */
  | "error";

export interface GradeValue {
  state: GradeState;
  /** Exactly what Moodle displays. */
  display: string;
  /** Parsed number when the display is numeric; null otherwise. */
  value: number | null;
  /** "percent" when the display ends in %, "points" for a bare number. */
  unit?: "percent" | "points";
  /** Moodle's pass/fail marker when the item has a grade to pass. */
  pass?: boolean;
}

export interface NumberOrDisplay {
  display: string;
  value: number | null;
}

export interface GradeRange {
  display: string;
  min: number | null;
  max: number | null;
}

export interface GradeWeight {
  display: string;
  percent: number | null;
  /** Moodle's aggregation hint when shown: "excluded", "dropped", "empty" (no grade yet) or "extra credit". */
  aggregationStatus?: string;
}

export type GradeRowKind =
  | "activity"
  | "manual"
  | "calculated"
  | "outcome"
  | "other"
  | "category-total"
  | "course-total";

export interface GradeReportItem {
  /** Moodle grade item ID (not a personal identifier). */
  itemId: number | null;
  kind: GradeRowKind;
  name: string;
  /** Moodle's element type label or icon title, e.g. "Assignment", "External tool". */
  typeLabel: string | null;
  /** For activity items: the Moodle module name from the activity link, e.g. "assign", "lti", "quiz". */
  activityType?: string;
  /** For activity items: same-site activity URL. */
  activityUrl?: string;
  /** For totals: Moodle's aggregation method as shown on the icon, e.g. "Weighted mean of grades". */
  aggregation?: string;
  categoryId: number | null;
  /** Category names from the top level down (the course root category is omitted). */
  categoryPath: string[];
  depth: number | null;
  weight?: GradeWeight;
  grade?: GradeValue;
  range?: GradeRange;
  percentage?: NumberOrDisplay;
  letterGrade?: string | null;
  rank?: string | null;
  average?: string | null;
  contributionToCourseTotal?: NumberOrDisplay;
  feedback?: string | null;
  feedbackTruncated?: boolean;
}

export interface GradeReportCategory {
  categoryId: number | null;
  name: string;
  depth: number | null;
  parentCategoryId: number | null;
  path: string[];
}

export interface CourseGradeReport {
  courseId: number;
  status: "complete" | "partial" | "empty" | "unavailable";
  source: {
    provider: "moodle";
    report: "grade/report/user" | "gradereport_user_get_grade_items";
    url: string;
    retrievedAt: string;
    transport: "browser-session" | "app-token";
  };
  columns: string[];
  courseTotal: GradeReportItem | null;
  categories: GradeReportCategory[];
  items: GradeReportItem[];
  counts?: {
    gradeItems: number;
    graded: number;
    notShown: number;
    hiddenUntilRelease: number;
    errors: number;
  };
  /** How the report compares with the course's visible graded-type activities (see computeGradeCoverage). */
  coverage?: GradeCoverage;
  warnings: string[];
  reason?: string;
  notes: string[];
}

export interface CourseActivity {
  moduleId: number;
  type: string;
  name: string;
}

export interface GradeCoverage {
  status: "all-in-report" | "activities-missing-from-report" | "unavailable";
  /** Visible activities of types that usually carry grades (assign, quiz, lti, ...). */
  gradedTypeActivityCount: number;
  missingFromReport: CourseActivity[];
  note: string;
}

/** Activity types that commonly carry a grade. Not every instance is graded. */
export const GRADED_ACTIVITY_TYPES = new Set([
  "assign",
  "quiz",
  "lti",
  "workshop",
  "lesson",
  "h5pactivity",
  "scorm",
  "turnitintooltwo",
  "coursework",
]);

/**
 * Compare the report's activity rows with the course's visible graded-type
 * activities. Missing activities are usually hidden from students in the
 * gradebook (their result may still be visible on the activity page, e.g. via
 * moodle_quiz_results for quizzes); some are simply ungraded (practice quizzes,
 * recording LTI links).
 */
export function computeGradeCoverage(report: CourseGradeReport, activities: CourseActivity[]): GradeCoverage {
  const reported = new Set<number>();
  for (const item of report.items) {
    const id = item.activityUrl ? Number(new URL(item.activityUrl).searchParams.get("id")) : NaN;
    if (Number.isSafeInteger(id)) reported.add(id);
  }
  const graded = activities.filter((activity) => GRADED_ACTIVITY_TYPES.has(activity.type));
  const missingFromReport = graded.filter((activity) => !reported.has(activity.moduleId));
  const quizzesMissing = missingFromReport.some((activity) => activity.type === "quiz");
  return {
    status: missingFromReport.length === 0 ? "all-in-report" : "activities-missing-from-report",
    gradedTypeActivityCount: graded.length,
    missingFromReport,
    note:
      missingFromReport.length === 0
        ? "Every visible activity of a usually-graded type has a row in the grade report."
        : `${missingFromReport.length} visible activit${missingFromReport.length === 1 ? "y has" : "ies have"} no row in the grade report. The teacher may hide them from the gradebook, or they may be ungraded. A missing row is not a zero.${quizzesMissing ? " For quizzes, call moodle_quiz_results: a quiz page often shows your own result even when the gradebook hides it." : ""}`,
  };
}

export const GRADE_REPORT_NOTES = [
  "Read-only copy of Moodle's own user grade report; Moodle remains the source of truth.",
  "\"not-shown\" means Moodle displays \"-\": the item is not graded yet, or its grade is not released to you. It is not a zero.",
  "Items a teacher hides completely do not appear at all, so a missing assessment is not evidence that it has no grade.",
  "Totals are Moodle's own aggregation of what it currently shows; when items are \"not-shown\" or marked \"empty\", a total is not a final or running mark.",
  "Category names (for example formative vs summative) and weights are reported exactly as Moodle shows them; nothing is inferred about which items count towards the final module mark.",
] as const;

export interface BuildGradeReportOptions {
  courseId: number;
  siteUrl: string;
  retrievedAt: string;
}

export function gradeReportUrl(siteUrl: string, courseId: number): string {
  const url = new URL("/grade/report/user/index.php", `${siteUrl.replace(/\/+$/, "")}/`);
  url.searchParams.set("id", String(courseId));
  return url.toString();
}

export function buildCourseGradeReport(
  snapshot: GradeReportPageSnapshot,
  options: BuildGradeReportOptions,
): CourseGradeReport {
  const base = {
    courseId: options.courseId,
    source: {
      provider: "moodle" as const,
      report: "grade/report/user" as const,
      url: gradeReportUrl(options.siteUrl, options.courseId),
      retrievedAt: options.retrievedAt,
      transport: "browser-session" as const,
    },
    notes: [...GRADE_REPORT_NOTES],
  };

  if (!snapshot.tablePresent) {
    const notice = snapshot.notices.map((text) => bounded(text, NOTICE_MAX_CHARS)).find(Boolean);
    return {
      ...base,
      status: "unavailable",
      columns: [],
      courseTotal: null,
      categories: [],
      items: [],
      warnings: [],
      reason: notice
        ? `Moodle did not show a grade report for this course. Moodle said: ${notice}`
        : "Moodle did not show a grade report table for this course (the gradebook may be hidden from students).",
    };
  }

  const warnings: string[] = [];
  const columns = snapshot.headerColumns.filter((name) => name !== "itemname");
  const categoriesById = new Map<number, GradeReportCategory>();
  const categories: GradeReportCategory[] = [];
  const items: GradeReportItem[] = [];
  /** Category stack by depth, for markup without usable IDs. */
  const stack: GradeReportCategory[] = [];
  let unparsedRows = 0;
  let skippedDataRows = 0;

  for (const row of snapshot.rows) {
    const nameCell = row.cells.find((cell) => cell.column === "itemname");
    if (!nameCell) {
      // Spacer/leader rows carry no data. Anything else without an item-name
      // cell is reported, so a layout change cannot silently drop grades.
      const hasData = row.cells.some((cell) => cell.column !== "" || cell.lines.length > 0);
      if (!row.classes.includes("spacer") && hasData) skippedDataRows += 1;
      continue;
    }
    const depth = levelOf(nameCell.classes);
    const rowCategoryIds = row.classes
      .map((name) => /^cat_(\d+)$/.exec(name)?.[1])
      .filter((id): id is string => Boolean(id))
      .map(Number);

    if (nameCell.classes.includes("category")) {
      const categoryId = idFrom(nameCell.id, "cat");
      const parentCategoryId = rowCategoryIds.filter((id) => id !== categoryId).at(-1) ?? null;
      while (stack.length > 0 && depth !== null && (stack.at(-1)?.depth ?? 0) >= depth) stack.pop();
      const parent =
        (parentCategoryId !== null ? categoriesById.get(parentCategoryId) : undefined) ?? stack.at(-1);
      const name = bounded(nameCell.lines.join(" "), NAME_MAX_CHARS) || "Unnamed category";
      const category: GradeReportCategory = {
        categoryId,
        name,
        depth,
        parentCategoryId: parent?.categoryId ?? parentCategoryId,
        // The depth-1 category is the course itself; omit it from paths.
        path: depth === 1 ? [] : [...(parent?.path ?? []), name],
      };
      categories.push(category);
      if (categoryId !== null) categoriesById.set(categoryId, category);
      stack.push(category);
      continue;
    }

    const isAggregate = nameCell.classes.includes("baggt") || nameCell.classes.includes("baggb");
    const isItem = nameCell.classes.includes("item");
    if (!isAggregate && !isItem) {
      unparsedRows += 1;
      continue;
    }

    const name = bounded(nameCell.itemName ?? nameCell.lines.join(" "), NAME_MAX_CHARS);
    const headerCategoryId = row.cells
      .map((cell) => (cell.headers ? /(?:^|\s)cat_(\d+)_\d+(?:\s|$)/.exec(cell.headers)?.[1] : undefined))
      .find((id): id is string => Boolean(id));
    const categoryId = headerCategoryId !== undefined ? Number(headerCategoryId) : rowCategoryIds.at(-1) ?? null;
    let category = categoryId !== null ? categoriesById.get(categoryId) : undefined;
    if (!category && isAggregate) {
      category = [...stack].reverse().find((candidate) => candidate.depth === depth);
    }
    if (!category && isItem) category = stack.at(-1);

    const isCourseTotal =
      isAggregate && (depth === 1 || category?.depth === 1 || /course total/i.test(`${nameCell.typeLabel ?? ""} ${name}`));
    const activity = activityFromLink(nameCell.link, options.siteUrl);
    const typeLabel = cleanTypeLabel(nameCell.typeLabel) ?? (isAggregate ? null : nameCell.iconTitle);
    const kind: GradeRowKind = isAggregate
      ? isCourseTotal
        ? "course-total"
        : "category-total"
      : activity
        ? "activity"
        : /calculat/i.test(`${typeLabel ?? ""} ${nameCell.iconTitle ?? ""}`)
          ? "calculated"
          : /outcome/i.test(typeLabel ?? "")
            ? "outcome"
            : /manual/i.test(typeLabel ?? "")
              ? "manual"
              : "other";

    const item: GradeReportItem = {
      itemId: idFrom(nameCell.id, "row"),
      kind,
      name: name || (isCourseTotal ? "Course total" : isAggregate ? "Category total" : "Unnamed grade item"),
      typeLabel,
      ...(activity ? { activityType: activity.type, activityUrl: activity.url } : {}),
      ...(isAggregate && nameCell.iconTitle ? { aggregation: bounded(nameCell.iconTitle, NAME_MAX_CHARS) } : {}),
      categoryId: category?.categoryId ?? categoryId,
      categoryPath: category?.path ?? [],
      depth,
    };

    for (const cell of row.cells) {
      switch (cell.column) {
        case "weight":
          item.weight = parseWeight(cell.lines);
          break;
        case "grade":
          item.grade = parseGrade(cell);
          break;
        case "range":
          item.range = parseRange(cell.lines.join(" "));
          break;
        case "percentage":
          item.percentage = parseNumberDisplay(cell.lines.join(" "));
          break;
        case "lettergrade":
          item.letterGrade = displayOrNull(cell.lines.join(" "));
          break;
        case "rank":
          item.rank = displayOrNull(cell.lines.join(" "));
          break;
        case "average":
          item.average = displayOrNull(cell.lines.join(" "));
          break;
        case "contributiontocoursetotal":
          item.contributionToCourseTotal = parseNumberDisplay(cell.lines.join(" "));
          break;
        case "feedback": {
          const text = cell.lines.join("\n").trim();
          item.feedback = text ? text.slice(0, GRADE_FEEDBACK_MAX_CHARS) : null;
          if (text.length > GRADE_FEEDBACK_MAX_CHARS) item.feedbackTruncated = true;
          break;
        }
        default:
          break;
      }
    }

    if (item.itemId === null) warnings.push(`A grade row (${item.name}) had no Moodle grade item ID.`);
    items.push(item);
  }

  if (skippedDataRows > 0) {
    warnings.push(`${skippedDataRows} report row(s) with data had no grade item name cell and were skipped.`);
  }
  if (unparsedRows > 0) {
    warnings.push(`${unparsedRows} report row(s) did not match Moodle's grade report layout and were skipped.`);
  }
  if (snapshot.totalRowCount > snapshot.rows.length) {
    warnings.push(
      `The report has ${snapshot.totalRowCount} rows; only the first ${snapshot.rows.length} were read.`,
    );
  }
  if (!columns.includes("grade")) {
    warnings.push("This course's report does not show a grade column to students.");
  }

  const courseTotal = items.find((item) => item.kind === "course-total") ?? null;
  const gradeItems = items.filter((item) => item.kind !== "course-total" && item.kind !== "category-total");
  const counts = {
    gradeItems: gradeItems.length,
    graded: gradeItems.filter((item) => item.grade?.state === "graded" || item.grade?.state === "graded-text").length,
    notShown: gradeItems.filter((item) => item.grade?.state === "not-shown").length,
    hiddenUntilRelease: gradeItems.filter((item) => item.grade?.state === "hidden-until-release").length,
    errors: gradeItems.filter((item) => item.grade?.state === "error").length,
  };

  return {
    ...base,
    status: items.length === 0 ? "empty" : warnings.length > 0 ? "partial" : "complete",
    columns,
    courseTotal,
    categories: categories
      .filter((category) => category.depth !== 1)
      .map((category) => ({ ...category })),
    items,
    counts,
    warnings,
    ...(items.length === 0 ? { reason: "Moodle shows no grade items visible to you in this course." } : {}),
  };
}

function levelOf(classes: string[]): number | null {
  for (const name of classes) {
    const match = /^level(\d+)$/.exec(name);
    if (match?.[1]) return Number(match[1]);
  }
  return null;
}

function idFrom(id: string | null, prefix: "row" | "cat"): number | null {
  if (!id) return null;
  const match = new RegExp(`^${prefix}_(\\d+)_\\d+$`).exec(id);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

function cleanTypeLabel(value: string | null): string | null {
  if (!value) return null;
  return bounded(value, NAME_MAX_CHARS) || null;
}

function activityFromLink(link: string | null, siteUrl: string): { type: string; url: string } | undefined {
  if (!link) return undefined;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return undefined;
  }
  const site = new URL(siteUrl);
  if (url.protocol !== "https:" || url.hostname !== site.hostname) return undefined;
  const match = /^\/mod\/([a-z0-9_]+)\/view\.php$/.exec(url.pathname);
  const cmid = url.searchParams.get("id");
  if (!match?.[1] || !cmid || !/^\d+$/.test(cmid)) return undefined;
  // Rebuild the URL so nothing but the activity ID is carried over.
  const safe = new URL(url.pathname, `${site.origin}/`);
  safe.searchParams.set("id", cmid);
  return { type: match[1], url: safe.toString() };
}

function parseNumber(value: string): number | null {
  const compact = value.replace(/\s+/g, "").replace(/%$/, "");
  if (!/^-?\d+(?:[.,]\d+)?$/.test(compact)) return null;
  const parsed = Number(compact.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function isDash(value: string): boolean {
  return value === "" || value === "-" || value === "–" || value === "—";
}

function displayOrNull(value: string): string | null {
  const trimmed = value.trim();
  return isDash(trimmed) ? null : bounded(trimmed, VALUE_MAX_CHARS);
}

function parseNumberDisplay(value: string): NumberOrDisplay {
  const display = bounded(value.trim(), VALUE_MAX_CHARS);
  return { display, value: isDash(display) ? null : parseNumber(display) };
}

function parseWeight(lines: string[]): GradeWeight {
  const [first = "", ...rest] = lines;
  const display = bounded(first, VALUE_MAX_CHARS);
  const hint = rest
    .join(" ")
    .replace(/[()]/g, "")
    .trim()
    .toLowerCase();
  return {
    display,
    percent: isDash(display) ? null : parseNumber(display),
    ...(hint ? { aggregationStatus: bounded(hint, 60) } : {}),
  };
}

function parseRange(value: string): GradeRange {
  const display = bounded(value.trim(), VALUE_MAX_CHARS);
  const match = /^(-?\d+(?:[.,]\d+)?)\s*[–—-]\s*(-?\d+(?:[.,]\d+)?)$/.exec(display.replace(/\s+/g, " "));
  if (match?.[1] && match[2]) return { display, min: parseNumber(match[1]), max: parseNumber(match[2]) };
  return { display, min: null, max: null };
}

function parseGrade(cell: GradeReportCellSnapshot): GradeValue {
  const display = bounded(cell.lines.join(" ").trim(), VALUE_MAX_CHARS);
  const pass = cell.classes.includes("gradepass") ? true : cell.classes.includes("gradefail") ? false : undefined;
  const withPass = (value: GradeValue): GradeValue => (pass === undefined ? value : { ...value, pass });

  if (cell.classes.includes("gradingerror")) return { state: "error", display, value: null };
  if (cell.classes.includes("datesubmitted")) return { state: "hidden-until-release", display, value: null };
  if (isDash(display)) return { state: "not-shown", display: display || "-", value: null };
  const value = parseNumber(display);
  if (value !== null) {
    return withPass({ state: "graded", display, value, unit: /%\s*$/.test(display) ? "percent" : "points" });
  }
  return withPass({ state: "graded-text", display, value: null });
}

function bounded(value: string, maxChars: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > maxChars ? `${collapsed.slice(0, maxChars - 1)}…` : collapsed;
}
