/**
 * Read-only parsing of the signed-in student's own results on a Moodle quiz
 * view page (/mod/quiz/view.php?id=<cmid>).
 *
 * Teachers often hide quiz grade items from the gradebook while still showing
 * students their own result on the quiz page, so moodle_course_grades alone can
 * miss quiz marks. Moodle's student quiz web services (mod_quiz_get_user_attempts,
 * mod_quiz_get_user_best_grade, ...) are mobile-service only, without `ajax`, so
 * the connector reads the same view page the student sees. It never starts,
 * continues or submits an attempt and never opens attempt reviews (which can
 * contain question content).
 *
 * Markup contract (Moodle core mod_quiz renderer, 4.1-4.5):
 * - result box: div#feedback with h3 "Your final grade for this quiz is X/Y." or,
 *   while more attempts are allowed, "<Grading method>: X / Y."; optional
 *   .quizgradefeedback (overall feedback), .quizteacherfeedback (gradebook
 *   comment) and .overriddennotice;
 * - attempts before 4.4: table.quizattemptsummary with header cells
 *   "Attempt", "State", "Marks / N", "Grade / N", "Review", "Feedback";
 * - attempts from 4.4: one card per attempt (h4.card-title "Attempt N") with a
 *   table.quizreviewsummary of th/td pairs (Status, Started, Completed,
 *   Duration, Marks, Grade);
 * - quiz information lines in .quizinfo (attempts allowed, grading method).
 */

export const QUIZ_MAX_ATTEMPTS_READ = 50;
export const QUIZ_FEEDBACK_MAX_CHARS = 4_000;
const LINE_MAX_CHARS = 300;

export interface QuizPageSnapshot {
  path: string;
  /** The `id` query parameter of the final page URL. */
  moduleIdParam: string | null;
  title: string;
  isQuizView: boolean;
  resultHeadings: string[];
  overallFeedback: string | null;
  teacherComment: string | null;
  overridden: boolean;
  infoLines: string[];
  attemptTable: { headers: string[]; rows: Array<{ classes: string[]; cells: string[] }> } | null;
  attemptCards: Array<{ name: string; items: Array<{ title: string; content: string }> }>;
  notices: string[];
}

/**
 * Runs in the browser page via page.evaluate (after PAGE_FUNCTION_NAME_SHIM).
 * Self-contained: it may not reference anything from this module's scope.
 */
export function extractQuizPageSnapshot(maxAttempts: number): QuizPageSnapshot {
  function text(element: Element | null): string {
    if (!element) return "";
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll("script, style, .accesshide, .sr-only, .visually-hidden, img").forEach((node) => node.remove());
    copy.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
    copy.querySelectorAll(".statedetails").forEach((node) => node.prepend("\n"));
    copy.querySelectorAll("p, div, li, h3, h4").forEach((node) => node.append("\n"));
    return (copy.textContent ?? "")
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter((line) => line.length > 0)
      .join("\n");
  }

  const box = document.querySelector("#feedback");
  const resultHeadings = box
    ? Array.from(box.querySelectorAll("h2, h3, h4")).map((heading) => text(heading)).filter(Boolean)
    : [];
  const table = document.querySelector("table.quizattemptsummary");
  const attemptTable = table
    ? {
        headers: Array.from(table.querySelectorAll("thead th")).map((th) => text(th)),
        rows: Array.from(table.querySelectorAll("tbody tr"))
          .slice(0, maxAttempts)
          .map((tr) => ({ classes: Array.from(tr.classList), cells: Array.from(tr.children).map((cell) => text(cell)) })),
      }
    : null;
  const attemptCards = Array.from(document.querySelectorAll(".card"))
    .filter((card) => card.querySelector("table.quizreviewsummary"))
    .slice(0, maxAttempts)
    .map((card) => ({
      name: text(card.querySelector(".card-title, .card-header")),
      items: Array.from(card.querySelectorAll("table.quizreviewsummary tr")).map((row) => ({
        title: text(row.querySelector("th")),
        content: text(row.querySelector("td")),
      })),
    }));
  const params = new URLSearchParams(location.search);

  return {
    path: location.pathname,
    moduleIdParam: params.get("id"),
    title: document.title,
    isQuizView: document.body?.id === "page-mod-quiz-view" || document.body?.classList.contains("path-mod-quiz") === true,
    resultHeadings,
    overallFeedback: box ? text(box.querySelector(".quizgradefeedback")) || null : null,
    teacherComment: box ? text(box.querySelector(".quizteacherfeedback")) || null : null,
    overridden: Boolean(box?.querySelector(".overriddennotice")),
    infoLines: Array.from(document.querySelectorAll(".quizinfo p, .quizinfo li"))
      .map((node) => text(node))
      .filter(Boolean)
      .slice(0, 20),
    attemptTable,
    attemptCards,
    notices: Array.from(document.querySelectorAll(".errorbox, #notice, .alert-danger, .alert-warning, .noreviewmessage"))
      .map((node) => text(node))
      .filter(Boolean)
      .slice(0, 5),
  };
}

export interface QuizScore {
  display: string;
  value: number | null;
  max: number | null;
  percent: number | null;
}

export type QuizAttemptState = "finished" | "in-progress" | "overdue" | "abandoned" | "unknown";

export interface QuizAttempt {
  number: number | null;
  state: QuizAttemptState;
  stateText: string;
  /** Submission/completion time as Moodle displays it. */
  completed?: string;
  /** Raw marks, shown only when the review options release marks. */
  marks?: QuizScore | null;
  /** Rescaled grade, shown only when released. */
  grade?: QuizScore | null;
  /** True when Moodle explicitly says "Not yet graded" (manual grading pending). */
  awaitingGrading?: boolean;
  feedback?: string | null;
}

export type QuizResultStatus =
  /** Moodle shows the student's quiz grade on the page. */
  | "graded"
  /** At least one finished attempt, but its grade is withheld or awaits manual grading. */
  | "not-released"
  /** Only unfinished attempts. */
  | "in-progress"
  /** No attempts and no grade. */
  | "no-attempts"
  /** The page did not show a quiz view (restricted, redirected or unexpected markup). */
  | "unavailable";

export interface QuizResult {
  moduleId: number;
  name: string;
  url: string;
  status: QuizResultStatus;
  /** The quiz's own grade for the student as shown on the page (per its grading method). */
  quizGrade: (QuizScore & { label: string; gradingMethod?: string }) | null;
  attempts: QuizAttempt[];
  attemptsAllowed?: string;
  gradingMethod?: string;
  overallFeedback?: string | null;
  teacherComment?: string | null;
  overridden?: boolean;
  reason?: string;
  warnings: string[];
}

export interface QuizIdentity {
  moduleId: number;
  name: string;
  url: string;
}

export function quizViewUrl(siteUrl: string, moduleId: number): string {
  const url = new URL("/mod/quiz/view.php", `${siteUrl.replace(/\/+$/, "")}/`);
  url.searchParams.set("id", String(moduleId));
  return url.toString();
}

export function parseQuizPage(snapshot: QuizPageSnapshot, quiz: QuizIdentity): QuizResult {
  const base = { moduleId: quiz.moduleId, name: quiz.name, url: quiz.url };
  const warnings: string[] = [];

  if (snapshot.path !== "/mod/quiz/view.php" || snapshot.moduleIdParam !== String(quiz.moduleId)) {
    return {
      ...base,
      status: "unavailable",
      quizGrade: null,
      attempts: [],
      reason: snapshot.notices[0]
        ? `Moodle did not show this quiz. Moodle said: ${bounded(snapshot.notices[0])}`
        : "Moodle redirected away from this quiz's page, so no result could be read.",
      warnings,
    };
  }

  const info = parseInfo(snapshot.infoLines);
  const quizGrade = parseQuizGrade(snapshot.resultHeadings);
  const attempts = snapshot.attemptTable
    ? parseAttemptTable(snapshot.attemptTable, warnings)
    : snapshot.attemptCards.map(parseAttemptCard);

  let status: QuizResultStatus;
  if (quizGrade) status = "graded";
  else if (attempts.some((attempt) => attempt.state === "finished")) status = "not-released";
  else if (attempts.some((attempt) => attempt.state === "in-progress" || attempt.state === "overdue")) status = "in-progress";
  else if (attempts.length > 0 || snapshot.resultHeadings.length > 0) status = "not-released";
  else status = "no-attempts";

  if (snapshot.resultHeadings.length > 0 && !quizGrade) {
    warnings.push("The result box did not contain a recognised grade line.");
  }
  if (!snapshot.isQuizView && attempts.length === 0 && !quizGrade) {
    warnings.push("The page did not look like a standard quiz view page.");
  }

  const reason =
    status === "not-released"
      ? attempts.some((attempt) => attempt.awaitingGrading)
        ? "At least one finished attempt is awaiting manual grading."
        : "You have finished attempts, but this quiz does not currently show you a grade (the teacher's review settings withhold it, or it is released later)."
      : status === "no-attempts"
        ? "Moodle shows no attempts and no grade for you on this quiz."
        : undefined;

  return {
    ...base,
    status,
    quizGrade: quizGrade
      ? { ...quizGrade, ...(info.gradingMethod && !quizGrade.gradingMethod ? { gradingMethod: info.gradingMethod } : {}) }
      : null,
    attempts,
    ...(info.attemptsAllowed ? { attemptsAllowed: info.attemptsAllowed } : {}),
    ...(info.gradingMethod ? { gradingMethod: info.gradingMethod } : {}),
    ...(snapshot.overallFeedback ? { overallFeedback: snapshot.overallFeedback.slice(0, QUIZ_FEEDBACK_MAX_CHARS) } : {}),
    ...(snapshot.teacherComment ? { teacherComment: snapshot.teacherComment.slice(0, QUIZ_FEEDBACK_MAX_CHARS) } : {}),
    ...(snapshot.overridden ? { overridden: true } : {}),
    ...(reason ? { reason } : {}),
    warnings,
  };
}

const GRADING_METHODS = /^(Highest grade|Average grade|First attempt|Last attempt)\s*:\s*(.+?)\.?$/i;

function parseQuizGrade(headings: string[]): (QuizScore & { label: string; gradingMethod?: string }) | null {
  for (const heading of headings) {
    const line = heading.replace(/\s+/g, " ").trim();
    const final = /^Your final grade for this quiz is\s+(.+?)\.?$/i.exec(line);
    if (final?.[1]) return { label: "Final grade", ...parseScore(final[1]) };
    const soFar = GRADING_METHODS.exec(line);
    if (soFar?.[1] && soFar[2]) {
      return { label: `${soFar[1]} so far`, gradingMethod: soFar[1], ...parseScore(soFar[2]) };
    }
  }
  return null;
}

function parseInfo(lines: string[]): { attemptsAllowed?: string; gradingMethod?: string } {
  const out: { attemptsAllowed?: string; gradingMethod?: string } = {};
  for (const line of lines) {
    const allowed = /^Attempts allowed:\s*(.+)$/i.exec(line);
    if (allowed?.[1]) out.attemptsAllowed = bounded(allowed[1]);
    const method = /^Grading method:\s*(.+)$/i.exec(line);
    if (method?.[1]) out.gradingMethod = bounded(method[1]);
  }
  return out;
}

/** Parse "13.50/15.00", "13.50 / 15.00", "9.00 out of 10.00 (90%)", "13.50", "Not yet graded". */
export function parseScore(raw: string): QuizScore {
  const display = bounded(raw.replace(/\s+/g, " ").trim());
  const number = "(-?\\d+(?:[.,]\\d+)?)";
  const slash = new RegExp(`^${number}\\s*/\\s*${number}`).exec(display);
  const outOf = new RegExp(`^${number}\\s+out of\\s+${number}(?:\\s*\\(${number}\\s*%\\))?`, "i").exec(display);
  const bare = new RegExp(`^${number}$`).exec(display);
  const value = toNumber(slash?.[1] ?? outOf?.[1] ?? bare?.[1]);
  const max = toNumber(slash?.[2] ?? outOf?.[2]);
  const shownPercent = toNumber(outOf?.[3]);
  const percent = shownPercent ?? (value !== null && max ? round2((value / max) * 100) : null);
  return { display, value, max, percent };
}

function parseAttemptTable(
  table: NonNullable<QuizPageSnapshot["attemptTable"]>,
  warnings: string[],
): QuizAttempt[] {
  const index = (pattern: RegExp) => table.headers.findIndex((header) => pattern.test(header));
  const attemptCol = index(/^attempt$/i);
  const stateCol = index(/^state$/i);
  const marksCol = index(/^marks\b/i);
  const gradeCol = index(/^grade\b/i);
  const feedbackCol = index(/^feedback$/i);
  const marksMax = toNumber(/\/\s*(-?\d+(?:[.,]\d+)?)/.exec(table.headers[marksCol] ?? "")?.[1]);
  const gradeMax = toNumber(/\/\s*(-?\d+(?:[.,]\d+)?)/.exec(table.headers[gradeCol] ?? "")?.[1]);
  if (stateCol < 0) warnings.push("The attempts table had no State column.");

  return table.rows.map((row) => {
    const cell = (col: number) => (col >= 0 ? (row.cells[col] ?? "") : "");
    const stateText = cell(stateCol);
    const [first = "", ...details] = stateText.split("\n");
    const completed = details.join(" ").replace(/^Submitted\s+/i, "").trim();
    const scoreWithMax = (col: number, max: number | null): QuizScore | null | undefined => {
      if (col < 0) return undefined;
      const value = cell(col).trim();
      if (!value) return null;
      const score = parseScore(value);
      const withMax = score.max === null && max !== null ? { ...score, max } : score;
      return {
        ...withMax,
        percent: withMax.percent ?? (withMax.value !== null && withMax.max ? round2((withMax.value / withMax.max) * 100) : null),
      };
    };
    const marks = scoreWithMax(marksCol, marksMax);
    const grade = scoreWithMax(gradeCol, gradeMax);
    const feedback = feedbackCol >= 0 ? cell(feedbackCol).slice(0, QUIZ_FEEDBACK_MAX_CHARS) || null : undefined;
    const notYetGraded = /not yet graded/i.test(`${cell(marksCol)} ${cell(gradeCol)}`);
    return {
      number: toNumber(cell(attemptCol)),
      state: attemptState(first),
      stateText: bounded(stateText.replace(/\n/g, " ")),
      ...(completed ? { completed: bounded(completed) } : {}),
      ...(marks !== undefined ? { marks: notYetGraded ? null : marks } : {}),
      ...(grade !== undefined ? { grade: notYetGraded ? null : grade } : {}),
      ...(notYetGraded ? { awaitingGrading: true } : {}),
      ...(feedback !== undefined ? { feedback } : {}),
    };
  });
}

function parseAttemptCard(card: QuizPageSnapshot["attemptCards"][number]): QuizAttempt {
  const item = (pattern: RegExp) => card.items.find((entry) => pattern.test(entry.title))?.content ?? "";
  const stateText = item(/^(status|state)$/i);
  const completed = item(/^(completed|submitted|finished)$/i);
  const marksText = item(/^marks$/i);
  const gradeText = item(/^grade$/i);
  const feedbackText = item(/^(feedback|overall feedback)$/i);
  const notYetGraded = /not yet graded/i.test(`${marksText} ${gradeText}`);
  const has = (pattern: RegExp) => card.items.some((entry) => pattern.test(entry.title));
  return {
    number: toNumber(/(\d+)/.exec(card.name)?.[1]),
    state: attemptState(stateText.split("\n")[0] ?? ""),
    stateText: bounded(stateText.replace(/\n/g, " ")),
    ...(completed ? { completed: bounded(completed) } : {}),
    ...(has(/^marks$/i) ? { marks: notYetGraded || !marksText ? null : parseScore(marksText) } : {}),
    ...(has(/^grade$/i) ? { grade: notYetGraded || !gradeText ? null : parseScore(gradeText) } : {}),
    ...(notYetGraded ? { awaitingGrading: true } : {}),
    ...(feedbackText ? { feedback: feedbackText.slice(0, QUIZ_FEEDBACK_MAX_CHARS) } : {}),
  };
}

function attemptState(value: string): QuizAttemptState {
  if (/^finished/i.test(value)) return "finished";
  if (/^in progress/i.test(value)) return "in-progress";
  if (/^overdue/i.test(value)) return "overdue";
  if (/^(never submitted|abandoned)/i.test(value)) return "abandoned";
  return "unknown";
}

function toNumber(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function bounded(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > LINE_MAX_CHARS ? `${collapsed.slice(0, LINE_MAX_CHARS - 1)}…` : collapsed;
}

export const QUIZ_RESULTS_NOTES = [
  "Read from each quiz's own page for the signed-in student only; no attempt is started or reviewed.",
  "quizGrade is the quiz's grade as the quiz page shows it (according to its grading method). The gradebook can differ (for example after an override), and items hidden from the gradebook are not thereby official module marks.",
  "\"not-released\" means finished attempts exist but Moodle does not show you a grade yet. It is not a zero.",
  "Not every visible quiz counts towards the module mark (mock and practice quizzes usually do not); use the assessment names and the module's assessment scheme.",
] as const;
