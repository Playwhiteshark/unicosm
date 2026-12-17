import type { DeviceToolCall, DeviceToolResult } from "./device-session.js";
import { changesSince } from "../../src/moodle/changes.js";

export const REVIEWER_ACCOUNT_ID = "reviewer_demo";
export const DEMO_COURSE_ID = 900001;
/** "Now" for the demo's moodle_changes, so its fixed dates always fall in the window. */
const DEMO_NOW_MS = Date.parse("2026-11-28T12:00:00.000Z");
export const DEMO_RECORDING_ID = "00000000-0000-4000-8000-000000900001";
export const DEMO_RESOURCE_ID = "demo:moodle:feedback-control";
export const DEMO_READING_LIST_URL = "https://demo.invalid/reading-lists/DEMO1001";
export const DEMO_LIBRARY_RECORD_ID = "demo-primo-001";
export const DEMO_DISCOVERY_ID = "990001";

const demoDocument = {
  title: "Feedback Control Notes (synthetic demo)",
  text: "A PID controller combines present error, accumulated error and error-rate terms. In this synthetic mobile-robot example, tune proportional action first, add derivative damping, then add only enough integral action to remove steady-state bias. Check actuator saturation and sensor noise before increasing gains.",
};

const demoLibraryRecord = {
  recordId: DEMO_LIBRARY_RECORD_ID,
  title: "Feedback Control for Small Robots (synthetic demo record)",
  creators: ["A. Researcher"],
  year: "2025",
  resourceType: "books",
  publisher: "Demo Academic Press",
  availability: "Available in synthetic reviewer data",
  subjects: ["robotics", "feedback control", "mobile robots"],
};

const demoUnionSections: Record<string, string> = {
  memberships: "Memberships\nRobotics Society — synthetic active membership\nMusic Society — synthetic active membership",
  bookings: "Bookings\nWelcome Fair Quiet Hour — synthetic booking\nRobotics Society taster session — synthetic booking",
  tickets: "Tickets\nWelcome Fair Quiet Hour — synthetic ticket\nReference: DEMO-TICKET-001",
  orders: "Orders\nSynthetic society membership order — completed\nReference: DEMO-ORDER-001",
  courses: "Courses & training\nSynthetic committee induction — completed\nSynthetic event-safety training — booked",
  submissions: "Submissions\nSynthetic volunteering application — submitted",
  elections: "Elections\nSynthetic department representative election — eligible to vote\nNo synthetic nomination is active",
  saved: "Saved\nSynthetic Robotics Society event\nSynthetic volunteering opportunity",
};

export function forwardReviewerDemo(call: DeviceToolCall): DeviceToolResult {
  const args = call.arguments;
  switch (call.tool) {
    case "connector_status":
      return ok(call, {
        name: "Unicosm",
        version: "0.1.0",
        mode: "reviewer-demo",
        data: "synthetic deterministic reviewer fixtures; no UCL account or paired laptop is used",
        providers: {
          moodle: { configured: true, auth: "synthetic reviewer fixture" },
          union: { configured: true, auth: "synthetic reviewer fixture" },
          readingLists: { enabled: true, auth: "synthetic reviewer fixture" },
          primo: { enabled: true, auth: "synthetic reviewer fixture" },
          discovery: { enabled: true, auth: "synthetic reviewer fixture" },
        },
      });
    case "document_cache_status":
      return ok(call, { enabled: true, documentCount: 1, policy: "synthetic reviewer fixtures only" });
    case "document_search": {
      const query = text(args, "query").toLowerCase();
      const matches = `${demoDocument.title} ${demoDocument.text}`.toLowerCase().includes(query);
      return ok(call, {
        query,
        results: matches ? [{ title: demoDocument.title, provider: "moodle", courseId: DEMO_COURSE_ID, snippet: demoDocument.text }] : [],
      });
    }
    case "moodle_status":
      return ok(call, { configured: true, authenticated: true, mode: "reviewer-demo", site: "synthetic reviewer Moodle fixture" });
    case "moodle_courses":
      return ok(call, { courses: [{ id: DEMO_COURSE_ID, shortName: "DEMO1001", fullName: "Robotics Foundations (synthetic demo)" }] });
    case "moodle_course_outline": {
      const courseId = number(args, "courseId");
      if (courseId !== DEMO_COURSE_ID) return fail(call, `Synthetic demo course ${courseId} was not found.`);
      return ok(call, {
        courseId,
        course: "Robotics Foundations (synthetic demo)",
        sections: [{ title: "Week 1 — Feedback control", activities: [
          { type: "page", name: "Control-loop overview" },
          { type: "resource", name: demoDocument.title, fileId: DEMO_RESOURCE_ID },
        ] }],
      });
    }
    case "moodle_resources": {
      const courseId = number(args, "courseId");
      if (courseId !== DEMO_COURSE_ID) return fail(call, `Synthetic demo course ${courseId} was not found.`);
      return ok(call, { courseId, sections: [{ title: "Week 1 — Feedback control", resources: [
        { name: demoDocument.title, kind: "file", fileId: DEMO_RESOURCE_ID, mediaType: "application/pdf" },
      ] }] });
    }
    case "moodle_read_resource": {
      const fileId = text(args, "fileId");
      if (fileId !== DEMO_RESOURCE_ID) return fail(call, `Synthetic demo resource ${fileId} was not found.`);
      const format = optionalText(args, "format") ?? "markdown";
      return ok(call, { title: demoDocument.title, format, content: format === "text" ? demoDocument.text : `# ${demoDocument.title}\n\n${demoDocument.text}`, source: "synthetic reviewer fixture" });
    }
    case "union_status":
      return ok(call, {
        transport: "synthetic reviewer fixture",
        site: "synthetic reviewer Students' Union UCL fixture",
        authenticated: true,
        accountPath: "/user/:id",
      });
    case "union_account_section": {
      const section = text(args, "section");
      const content = demoUnionSections[section];
      if (!content) return fail(call, `Synthetic demo Union section ${section} is not available.`);
      return ok(call, {
        site: "synthetic reviewer Students' Union UCL fixture",
        authenticated: true,
        section,
        accountPath: `/user/:id/${section}`,
        text: content,
        truncated: false,
        note: "Synthetic reviewer fixture; no real Students' Union account or UCL identity is used.",
      });
    }
    case "reading_list_for_module": {
      const moduleCode = text(args, "moduleCode").toUpperCase();
      return ok(call, { moduleCode, lists: moduleCode === "DEMO1001" ? [{ title: "Robotics Foundations reading list (synthetic demo)", listUrl: DEMO_READING_LIST_URL, period: "2026-27" }] : [] });
    }
    case "reading_list_items": {
      const listUrl = text(args, "listUrl");
      if (listUrl !== DEMO_READING_LIST_URL) return fail(call, "Only the synthetic DEMO1001 reading list is available in reviewer mode.");
      return ok(call, { title: "Robotics Foundations reading list (synthetic demo)", items: [
        { importance: "Essential", title: demoLibraryRecord.title, creator: "A. Researcher", year: "2025" },
        { importance: "Recommended", title: "Perception and Planning in Educational Robotics (synthetic demo item)", creator: "B. Example", year: "2024" },
      ] });
    }
    case "library_search": {
      const query = text(args, "query").toLowerCase();
      const matches = `${demoLibraryRecord.title} ${demoLibraryRecord.subjects.join(" ")}`.toLowerCase().includes(query);
      return ok(call, { query, total: matches ? 1 : 0, records: matches ? [demoLibraryRecord] : [] });
    }
    case "library_record": {
      const recordId = text(args, "recordId");
      return recordId === DEMO_LIBRARY_RECORD_ID ? ok(call, demoLibraryRecord) : fail(call, `Synthetic demo library record ${recordId} was not found.`);
    }
    case "library_suggest": {
      const query = text(args, "query");
      return ok(call, { query, suggestions: ["robotics feedback control", "robotics perception", "robotics motion planning"] });
    }
    case "library_cite": {
      const ids = args.recordIds;
      if (!Array.isArray(ids) || ids.some((id) => id !== DEMO_LIBRARY_RECORD_ID)) return fail(call, "Reviewer demo citation supports only demo-primo-001.");
      return ok(call, { style: optionalText(args, "style") ?? "apa7", citations: [{ recordId: DEMO_LIBRARY_RECORD_ID, citation: "Researcher, A. (2025). Feedback Control for Small Robots (synthetic demo record). Demo Academic Press. [Synthetic reviewer fixture]" }], warning: "Verify citations before academic use." });
    }
    case "ucl_discovery_record": {
      const eprintId = text(args, "eprintId");
      if (eprintId !== DEMO_DISCOVERY_ID) return fail(call, `Synthetic demo Discovery record ${eprintId} was not found.`);
      return ok(call, { eprintId, title: "Learning Safe Manipulation from Vision (synthetic demo record)", creators: ["D. Demonstrator", "E. Example"], year: "2026", type: "article", abstract: "A synthetic reviewer fixture about vision-based manipulation with uncertainty estimates and conservative fallback behavior.", source: "synthetic reviewer fixture" });
    }
    case "moodle_find_activity": {
      const query = text(args, "query").toLowerCase();
      const activities = [
        { courseId: DEMO_COURSE_ID, courseShortname: "DEMO1001", sectionNumber: 1, sectionName: "Week 1 — Feedback control", moduleId: 900102, name: "Peer assessment survey (synthetic)", type: "lti", url: "https://demo.invalid/mod/lti/view.php?id=900102", matchedIn: "name", completion: { state: "incomplete", conditions: ["To do: View"] } },
        { courseId: DEMO_COURSE_ID, courseShortname: "DEMO1001", sectionNumber: 1, sectionName: "Week 1 — Feedback control", moduleId: 900101, name: "Practical test 1 (synthetic)", type: "quiz", url: "https://demo.invalid/mod/quiz/view.php?id=900101", matchedIn: "name", completion: { state: "complete" } },
      ];
      const results = activities.filter((activity) => query.split(/\s+/).every((word) => activity.name.toLowerCase().includes(word)));
      return ok(call, { query, searchedCourses: 1, totalCourses: 1, resultCount: results.length, results, notes: ["Synthetic reviewer fixture; no UCL account is used."] });
    }
    case "moodle_changes": {
      const courseIds = Array.isArray(args.courseIds) ? args.courseIds : undefined;
      if (courseIds && courseIds.some((id) => id !== DEMO_COURSE_ID)) return fail(call, "Not enrolled Moodle courses in the synthetic demo; use the demo course ID.");
      // The demo's clock stands still on DEMO_NOW, so the fixture answers the same way on any day.
      let sinceMs: number;
      try {
        sinceMs = changesSince({ since: typeof args.since === "string" ? args.since : undefined, sinceDays: typeof args.sinceDays === "number" ? args.sinceDays : undefined }, DEMO_NOW_MS, "Europe/London");
      } catch (error) {
        return fail(call, (error as Error).message);
      }
      const limit = typeof args.limit === "number" ? args.limit : 60;
      const all = [
        { at: "2026-11-24T09:00:00.000Z", change: { moduleId: 900102, name: "Peer assessment survey (synthetic)", type: "lti", section: "Week 1 — Feedback control", url: "https://demo.invalid/mod/lti/view.php?id=900102", changed: ["added, or its settings or description changed"], updatedAt: "2026-11-24T09:00:00.000Z" } },
        { at: "2026-11-21T10:00:00.000Z", change: { moduleId: 900103, name: "Lecture notes (synthetic)", type: "resource", section: "Week 1 — Feedback control", url: "https://demo.invalid/mod/resource/view.php?id=900103", changed: ["files added or changed"], files: ["week1-notes.pdf"] } },
      ].filter((entry) => Date.parse(entry.at) > sinceMs).map((entry) => entry.change);
      const changes = all.slice(0, limit);
      return ok(call, {
        since: new Date(Math.floor(sinceMs / 1000) * 1000).toISOString(),
        checkedCourses: 1,
        totalCourses: 1,
        changeCount: changes.length,
        ...(all.length > changes.length ? { changesFound: all.length, truncated: `Only the first ${limit} of ${all.length} changes are listed; some or all changes in DEMO1001 are left out. Pass courseIds or a later date for the rest.` } : {}),
        courses: changes.length > 0 ? [{ courseId: DEMO_COURSE_ID, shortname: "DEMO1001", fullname: "Demo Control Engineering (synthetic)", changes }] : [],
        notes: ["Synthetic reviewer fixture; no UCL account is used. The demo's today is 28 November 2026."],
      });
    }
    case "moodle_announcements": {
      const courseId = number(args, "courseId");
      if (courseId !== DEMO_COURSE_ID) return fail(call, `Synthetic demo course ${courseId} was not found.`);
      return ok(call, {
        courseId,
        forum: { moduleId: 900100, name: "Announcements", url: "https://demo.invalid/mod/forum/view.php?id=900100" },
        status: "ok",
        sinceDays: 14,
        announcements: [
          {
            discussionId: 900001,
            title: "Peer assessment survey open (synthetic)",
            author: "Demo Lecturer",
            postedAt: "2026-11-24T09:00:00.000Z",
            pinned: false,
            url: "https://demo.invalid/mod/forum/discuss.php?d=900001",
            body: "The synthetic peer assessment survey is open until Friday 23:45. Complete it from the Week 1 section.",
            links: [{ text: "Peer assessment survey", kind: "moodle-activity", activityType: "lti", moduleId: 900102, url: "https://demo.invalid/mod/lti/view.php?id=900102" }],
            attachments: [],
            replyCount: 0,
          },
        ],
        warnings: [],
        notes: ["Synthetic reviewer fixture; no UCL account is used."],
      });
    }
    case "moodle_course_grades": {
      const courseId = number(args, "courseId");
      if (courseId !== DEMO_COURSE_ID) return fail(call, `Synthetic demo course ${courseId} was not found.`);
      return ok(call, demoCourseGrades(courseId));
    }
    case "moodle_quiz_results": {
      const courseId = number(args, "courseId");
      if (courseId !== DEMO_COURSE_ID) return fail(call, `Synthetic demo course ${courseId} was not found.`);
      return ok(call, demoQuizResults(courseId));
    }
    case "moodle_recordings": {
      const courseId = number(args, "courseId");
      if (courseId !== DEMO_COURSE_ID) return fail(call, `Synthetic demo course ${courseId} was not found.`);
      return ok(call, { courseId, recordingCount: 1, recordings: [
        { recordingId: DEMO_RECORDING_ID, title: "Week 1 lecture — Feedback control (synthetic demo)", recordedAt: "2026-10-05T09:00:00.000Z", durationMinutes: 50, hasCaptions: true },
      ] });
    }
    case "moodle_recording_transcript": {
      const courseId = number(args, "courseId");
      if (courseId !== DEMO_COURSE_ID || text(args, "recordingId") !== DEMO_RECORDING_ID) {
        return fail(call, "Synthetic demo recording was not found.");
      }
      return ok(call, {
        courseId,
        recording: { recordingId: DEMO_RECORDING_ID, title: "Week 1 lecture — Feedback control (synthetic demo)", hasCaptions: true },
        truncated: false,
        transcript: "[00:00:05] Speaker 1: Today we look at feedback control: measure the output, compare it with the target, and correct the input.",
        note: "Synthetic reviewer fixture.",
      });
    }
    default:
      return fail(call, "Tool is not available in reviewer demo mode.");
  }
}

function demoCourseGrades(courseId: number) {
  const summative = ["Summative assessment (synthetic)"];
  const formative = ["Formative practice (synthetic)"];
  return {
    courseId,
    status: "complete",
    source: { provider: "moodle", report: "grade/report/user", url: "https://demo.invalid/grade/report/user/index.php?id=900001", retrievedAt: "2026-11-30T12:00:00.000Z", transport: "synthetic reviewer fixture" },
    columns: ["weight", "grade", "range", "percentage", "feedback", "contributiontocoursetotal"],
    courseTotal: { itemId: 9001, kind: "course-total", name: "Course total", typeLabel: null, aggregation: "Weighted mean of grades", categoryId: 1, categoryPath: [], depth: 1, weight: { display: "-", percent: null }, grade: { state: "graded", display: "68.00", value: 68, unit: "points" }, range: { display: "0.00–100.00", min: 0, max: 100 }, percentage: { display: "68.00 %", value: 68 }, feedback: null, contributionToCourseTotal: { display: "-", value: null } },
    categories: [
      { categoryId: 2, name: summative[0], depth: 2, parentCategoryId: 1, path: summative },
      { categoryId: 3, name: formative[0], depth: 2, parentCategoryId: 1, path: formative },
    ],
    items: [
      { itemId: 9101, kind: "activity", name: "Coursework 1 — PID tuning report (synthetic)", typeLabel: "Assignment", activityType: "assign", categoryId: 2, categoryPath: summative, depth: 3, weight: { display: "40.00 %", percent: 40 }, grade: { state: "graded", display: "68.00", value: 68, unit: "points" }, range: { display: "0.00–100.00", min: 0, max: 100 }, percentage: { display: "68.00 %", value: 68 }, feedback: "Clear derivation of the controller; justify the chosen gains with a step-response plot.", contributionToCourseTotal: { display: "27.20 %", value: 27.2 } },
      { itemId: 9102, kind: "activity", name: "Final exam (synthetic)", typeLabel: "Assignment", activityType: "assign", categoryId: 2, categoryPath: summative, depth: 3, weight: { display: "60.00 %", percent: 60, aggregationStatus: "empty" }, grade: { state: "not-shown", display: "-", value: null }, range: { display: "0.00–100.00", min: 0, max: 100 }, percentage: { display: "-", value: null }, feedback: null, contributionToCourseTotal: { display: "-", value: null } },
      { itemId: 9103, kind: "category-total", name: "Summative assessment (synthetic) total", typeLabel: "Category total", aggregation: "Weighted mean of grades", categoryId: 2, categoryPath: summative, depth: 2, weight: { display: "100.00 %", percent: 100 }, grade: { state: "graded", display: "68.00", value: 68, unit: "points" }, range: { display: "0.00–100.00", min: 0, max: 100 }, percentage: { display: "68.00 %", value: 68 }, feedback: null, contributionToCourseTotal: { display: "-", value: null } },
      { itemId: 9201, kind: "activity", name: "Weekly quiz (synthetic)", typeLabel: "External tool", activityType: "lti", categoryId: 3, categoryPath: formative, depth: 3, weight: { display: "0.00 %", percent: 0 }, grade: { state: "graded", display: "8.00", value: 8, unit: "points" }, range: { display: "0.00–10.00", min: 0, max: 10 }, percentage: { display: "80.00 %", value: 80 }, feedback: null, contributionToCourseTotal: { display: "0.00 %", value: 0 } },
    ],
    counts: { gradeItems: 3, graded: 2, notShown: 1, hiddenUntilRelease: 0, errors: 0 },
    warnings: [],
    notes: ["Synthetic reviewer fixture; no UCL account is used.", "\"not-shown\" means Moodle displays \"-\": not graded yet or not released. It is not a zero."],
  };
}

function demoQuizResults(courseId: number) {
  return {
    courseId,
    source: { provider: "moodle", page: "mod/quiz/view.php", retrievedAt: "2026-11-30T12:00:00.000Z", transport: "synthetic reviewer fixture" },
    visibleQuizCount: 1,
    quizzes: [
      {
        moduleId: 900101,
        name: "Practical test 1 (synthetic)",
        url: "https://demo.invalid/mod/quiz/view.php?id=900101",
        status: "graded",
        quizGrade: { label: "Final grade", display: "13.50/15.00", value: 13.5, max: 15, percent: 90 },
        attempts: [
          { number: 1, state: "finished", stateText: "Finished Submitted Monday, 3 November 2026, 10:12 AM", completed: "Monday, 3 November 2026, 10:12 AM", marks: { display: "13.50", value: 13.5, max: 15, percent: 90 }, grade: { display: "13.50", value: 13.5, max: 15, percent: 90 } },
        ],
        attemptsAllowed: "1",
        gradingMethod: "Highest grade",
        warnings: [],
      },
    ],
    warnings: [],
    notes: ["Synthetic reviewer fixture; no UCL account is used."],
  };
}

function ok(call: DeviceToolCall, value: unknown): DeviceToolResult {
  return { type: "tool_result", requestId: call.requestId, ok: true, content: JSON.stringify(value, null, 2) };
}
function fail(call: DeviceToolCall, error: string): DeviceToolResult {
  return { type: "tool_result", requestId: call.requestId, ok: false, error };
}
function text(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0) throw new Error(`${name} is required.`);
  return value;
}
function optionalText(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${name} must be a string.`);
  return value;
}
function number(args: Record<string, unknown>, name: string): number {
  const value = args[name];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} is required.`);
  return value;
}
