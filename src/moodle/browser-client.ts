import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { browserStorageStatePath } from "./browser-state.js";
import { collectChanges, updateCheckFrom, type ChangesInput } from "./changes.js";
import {
  classifyCaptionFetch,
  deliveryInfoAccess,
  isPanoptoHost,
  isPanoptoId,
  joinWithSoftDeadline,
  panoptoListFrameInfo,
  srtToTranscript,
  summarizeSessions,
  type CaptionFetch,
  type PanoptoSessionRow,
  type RecordingSummary,
} from "./panopto.js";
import {
  buildCourseGradeReport,
  computeGradeCoverage,
  extractGradeReportSnapshot,
  GRADE_REPORT_MAX_ROWS,
  gradeReportUrl,
  PAGE_FUNCTION_NAME_SHIM,
  type CourseActivity,
  type CourseGradeReport,
  type GradeReportPageSnapshot,
} from "./grades.js";
import {
  extractQuizPageSnapshot,
  parseQuizPage,
  QUIZ_MAX_ATTEMPTS_READ,
  QUIZ_RESULTS_NOTES,
  quizViewUrl,
  type QuizPageSnapshot,
  type QuizResult,
} from "./quiz.js";
import {
  ACTIVITY_EXTRAS_SHIM,
  completionFromRendered,
  completionFromState,
  rawStateCompletion,
  searchActivities,
  type ActivityCompletion,
  type RenderedActivityExtras,
  type SearchableActivity,
} from "./activity-search.js";
import {
  ANNOUNCEMENT_BODY_MAX_CHARS,
  ANNOUNCEMENT_FORUM_NAME,
  ANNOUNCEMENT_NOTES,
  buildAnnouncement,
  extractDiscussionSnapshot,
  extractForumListSnapshot,
  FORUM_LIST_MAX_DISCUSSIONS,
  listRowTime,
  type Announcement,
  type DiscussionSnapshot,
  type ForumListSnapshot,
} from "./announcements.js";
import { BrowserIdleLifecycle, DEFAULT_BROWSER_IDLE_TIMEOUT_MS } from "../browser/idle-lifecycle.js";
import { launchTarget } from "../browser/select.js";

export interface BrowserMoodleConfig {
  siteUrl: string;
  profileDirectory: string;
  channel: string;
  headless: boolean;
  idleTimeoutMs?: number;
}

interface FileRef {
  courseId: number;
  moduleId: number;
  moduleName: string;
  moduleType: string;
  moduleUrl?: string | undefined;
  expiresAt: number;
  /** Set for a file inside a Moodle folder activity: its same-host pluginfile URL. */
  folderFileUrl?: string | undefined;
  /** Set for a file linked from rendered label content. */
  embeddedFileUrl?: string | undefined;
}

const MAX_FOLDERS_PER_COURSE = 20;
const PAGE_STATE_TTL_MS = 10 * 60_000;
const MAX_SECTIONS_PER_COURSE = 60;
const CONSECUTIVE_SECTION_MISSES = 5;
/** Reuse a verified signed-in page for this long instead of reloading the dashboard. */
const SESSION_REUSE_MS = 10 * 60_000;
/** Minimum spacing between Moodle page loads, so calls look like ordinary browsing. */
const MIN_NAVIGATION_GAP_MS = 1_500;
const FOLDER_LISTING_TTL_MS = 10 * 60_000;
const PANOPTO_LISTING_TTL_MS = 10 * 60_000;
const PANOPTO_LISTING_DEADLINE_MS = 68_000;
/** Longest a single tool call waits for the listing before asking for a retry. */
const PANOPTO_SOFT_DEADLINE_MS = 45_000;
export const PANOPTO_STILL_LOADING =
  "Panopto is still loading this course's recordings (a cold start can take about a minute). Call the same tool again in about 20 seconds; the listing keeps loading in the meantime.";
const MAX_FILES_PER_FOLDER = 100;
const MAX_LABEL_DESCRIPTION_CHARS = 8_000;
const MAX_LABEL_NAME_CHARS = 1_000;
const MAX_PAGE_TEXT_CHARS = 500_000;

interface PanoptoListing {
  recordings: RecordingSummary[];
  folderId: string;
  origin: string;
  expiresAt: number;
}

interface CourseModule {
  id?: number | undefined;
  name?: string | undefined;
  modname?: string | undefined;
  instance?: number | undefined;
  url?: string | undefined;
  visible?: number | boolean | undefined;
  description?: string | undefined;
  completion?: ActivityCompletion | undefined;
  dates?: string[] | undefined;
}

interface CourseSection {
  id?: number | undefined;
  name?: string | undefined;
  section?: number | undefined;
  summary?: string | undefined;
  visible?: number | boolean | undefined;
  modules?: CourseModule[] | undefined;
}

interface CourseStateSection {
  id?: number | undefined;
  section?: number | undefined;
  number?: number | undefined;
  title?: string | undefined;
  rawtitle?: string | null | undefined;
  cmlist?: number[] | undefined;
  visible?: boolean | undefined;
  sectionurl?: string | undefined;
}

interface CourseStateModule {
  id?: number | undefined;
  name?: string | undefined;
  visible?: boolean | undefined;
  uservisible?: boolean | undefined;
  sectionid?: number | undefined;
  sectionnumber?: number | undefined;
  module?: string | undefined;
  modname?: string | undefined;
  url?: string | undefined;
  description?: string | undefined;
  embeddedLinks?: EmbeddedModuleLink[] | undefined;
  completion?: ActivityCompletion | undefined;
  /** Moodle's rendered activity dates ("Opens: …", "Due: …"), when a page was read. */
  dates?: string[] | undefined;
}

interface EmbeddedModuleLink {
  name: string;
  url: string;
  kind: "file" | "activity" | "external";
  activityType?: string | undefined;
}

interface RenderedModuleDetail {
  id: number;
  name: string;
  description: string;
  links: Array<{ name: string; href: string }>;
  extras?: RenderedActivityExtras | undefined;
}

interface CourseState {
  course?: Record<string, unknown> | undefined;
  section: CourseStateSection[];
  cm: CourseStateModule[];
  incomplete?: {
    missingSections: number[];
    reason: string;
  } | undefined;
}

interface BrowserFetchedResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  bytes: Buffer;
}

export type BrowserResourceResponseKind = "file" | "moodle-html" | "reject";

const FILE_ID_TTL_MS = 60 * 60 * 1000;
/** Quiz view pages read per moodle_quiz_results call (each is one paced page load). */
const MAX_QUIZZES_PER_CALL = 10;
/** Wall-clock budget for one moodle_find_activity call, inside the 90 s production deadline. */
const FIND_ACTIVITY_BUDGET_MS = 55_000;
/** Wall-clock budget for one moodle_announcements call. */
const ANNOUNCEMENTS_BUDGET_MS = 55_000;
/** Errors that affect every page in the session; surface them instead of skipping a course. */
const SESSION_FAILURE = /not authenticated|not usable|has expired|cloudflare|browser check/i;
const MAX_RAW_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

export class BrowserMoodleClient {
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private page: Page | undefined;
  private opening: Promise<{ context: BrowserContext; page: Page }> | undefined;
  private readonly fileRefs = new Map<string, FileRef>();
  /** When the dashboard last confirmed a signed-in session in the open page. */
  private lastVerifiedAt = 0;
  private lastNavigationAt = 0;
  /** Course structure read from pages while the data endpoint is blocked. */
  private readonly pageStates = new Map<number, { state: CourseState; expiresAt: number }>();
  /** Rendered module text/links absent from core_courseformat_get_state (notably labels). */
  private readonly renderedCourseDetails = new Map<number, {
    details: Map<number, RenderedModuleDetail>;
    sectionDetails: Map<number, Map<number, RenderedModuleDetail>>;
    expiresAt: number;
  }>();
  /** Folder file listings by folder URL, kept briefly so repeat calls skip the slow page scan. */
  private readonly folderListings = new Map<string, { files: Array<{ name: string; path: string; url: string }>; expiresAt: number }>();
  /** Successful Panopto folder inventories; transcripts reuse these for ten minutes. */
  private readonly panoptoListings = new Map<number, PanoptoListing>();
  /** One shared Panopto listing job per course, joined by concurrent and retried calls. */
  private readonly panoptoInflight = new Map<number, Promise<PanoptoListing>>();
  /**
   * Panopto session cookies from the last LTI launch, kept in memory only. The
   * saved sign-in state holds no Panopto cookies, so without these every idle
   * browser close would leave the cached listing pointing at a signed-out
   * browser.
   */
  private panoptoCookies: Awaited<ReturnType<BrowserContext["cookies"]>> = [];
  private readonly lifecycle: BrowserIdleLifecycle;

  constructor(private readonly config: BrowserMoodleConfig) {
    this.lifecycle = new BrowserIdleLifecycle(config.idleTimeoutMs ?? DEFAULT_BROWSER_IDLE_TIMEOUT_MS, () =>
      this.closeBrowser(),
    );
  }

  get profileExists(): boolean {
    return (
      fs.existsSync(this.config.profileDirectory) ||
      fs.existsSync(browserStorageStatePath(this.config.profileDirectory))
    );
  }

  async status() {
    const courses = await this.courses();
    return {
      transport: "browser-session",
      site: this.config.siteUrl,
      authenticated: true,
      siteName: "UCL Moodle",
      detectedCourseCount: courses.length,
    };
  }

  async courses() {
    return this.lifecycle.run(async () => {
      let data: Record<string, unknown>;
      try {
        data = await this.ajax<Record<string, unknown>>(
        "core_course_get_enrolled_courses_by_timeline_classification",
        {
          classification: "all",
          limit: 0,
          offset: 0,
          sort: "fullname",
          customfieldname: "",
          customfieldvalue: "",
          searchvalue: "",
        },
      );
      } catch (error) {
        if (!isDataEndpointBlocked(error)) throw error;
        return this.coursesFromProfilePage();
      }

      const courses = Array.isArray(data.courses) ? data.courses : [];
      return courses
        .filter(isRecord)
        .map((course) => ({
          id: numberField(course, "id"),
          fullname: stringField(course, "fullname"),
          shortname: stringField(course, "shortname"),
          category: stringField(course, "coursecategory"),
          visible: booleanish(course.visible),
          startDate: numberField(course, "startdate"),
          endDate: numberField(course, "enddate"),
          viewUrl: safeSameSiteUrl(stringField(course, "viewurl"), this.config.siteUrl),
        }))
        .filter((course) => typeof course.id === "number");
    });
  }

  async courseContents(courseId: number): Promise<CourseSection[]> {
    return this.lifecycle.run(async () => {
      const state = await this.courseState(courseId);
      return this.courseContentsFromState(state);
    });
  }

  async outline(courseId: number) {
    return this.lifecycle.run(async () => {
      const state = await this.courseState(courseId);
      const sections = this.courseContentsFromState(state);
      return {
        courseId,
        sections: sections.map((section) => ({
          id: section.id,
          number: section.section,
          name: section.name ?? "",
          visible: booleanish(section.visible),
          summary: section.summary ?? "",
          modules: (section.modules ?? []).map((module) => ({
            id: module.id,
            name: module.name ?? "",
            type: module.modname ?? "unknown",
            instance: module.instance,
            visible: booleanish(module.visible),
            url: safeSameSiteUrl(module.url, this.config.siteUrl),
            description: module.description ?? "",
            ...(module.modname !== "label" && module.completion ? { completion: outlineCompletion(module.completion) } : {}),
            ...(module.dates && module.dates.length > 0 ? { dates: module.dates } : {}),
          })),
        })),
        ...(state.incomplete ? { incomplete: state.incomplete } : {}),
        notes: [COMPLETION_NOTE],
      };
    });
  }

  async resources(courseId: number) {
    return this.lifecycle.run(async () => {
      this.pruneFileRefs();
      const state = await this.courseState(courseId);
      const modulesById = new Map<number, CourseStateModule>();
      for (const module of state.cm) {
        if (typeof module.id === "number") modulesById.set(module.id, module);
      }

      // Folder activities (e.g. "Past Tests") hold files that the course state
      // does not list; open each visible folder page and list its files.
      const folderFiles = new Map<number, Array<{ name: string; path: string; url: string }>>();
      let folderCount = 0;
      for (const module of state.cm) {
        const type = module.module ?? module.modname;
        const url = safeSameSiteUrl(module.url, this.config.siteUrl);
        if (type !== "folder" || typeof module.id !== "number" || !url || module.uservisible === false) continue;
        if (++folderCount > MAX_FOLDERS_PER_COURSE) break;
        try {
          const cached = this.folderListings.get(url);
          if (cached && cached.expiresAt > Date.now()) {
            folderFiles.set(module.id, cached.files);
          } else {
            const files = await this.folderFileLinks(url);
            this.folderListings.set(url, { files, expiresAt: Date.now() + FOLDER_LISTING_TTL_MS });
            folderFiles.set(module.id, files);
          }
        } catch {
          folderFiles.set(module.id, []);
        }
      }

      return {
        courseId,
        sections: state.section.map((section) => {
          const resources: Array<Record<string, unknown>> = [];
          const links: Array<Record<string, unknown>> = [];
          const seenResources = new Set<string>();
          const seenLinks = new Set<string>();
          const addLink = (link: Record<string, unknown>, key: string) => {
            if (seenLinks.has(key)) return;
            seenLinks.add(key);
            links.push(link);
          };

          for (const moduleId of section.cmlist ?? []) {
            const module = modulesById.get(moduleId);
            if (!module || typeof module.id !== "number") continue;

            const moduleType = module.module ?? module.modname ?? "unknown";
            const moduleUrl = safeSameSiteUrl(module.url, this.config.siteUrl);
            if (moduleUrl) {
              addLink({ moduleId: module.id, name: module.name ?? "", type: moduleType, url: moduleUrl }, moduleUrl);
            }

            for (const embedded of module.embeddedLinks ?? []) {
              if (embedded.kind === "file") {
                if (seenResources.has(embedded.url)) continue;
                seenResources.add(embedded.url);
                const fileId = randomUUID();
                const displayName = embedded.name || module.name || "Moodle label file";
                this.fileRefs.set(fileId, {
                  courseId,
                  moduleId: module.id,
                  moduleName: displayName,
                  moduleType: "label",
                  expiresAt: Date.now() + FILE_ID_TTL_MS,
                  embeddedFileUrl: embedded.url,
                });
                resources.push({
                  fileId,
                  moduleId: module.id,
                  moduleName: displayName,
                  moduleType: "label-file",
                  displayName,
                  embeddedFilePath: stablePluginfilePath(embedded.url),
                  resolvesOnFetch: true,
                });
                continue;
              }
              addLink(
                {
                  moduleId: module.id,
                  name: embedded.name,
                  type: embedded.activityType ?? "external",
                  url: embedded.url,
                },
                embedded.url,
              );
            }

            if (moduleType === "folder" && moduleUrl) {
              const folderName = module.name ?? "Moodle folder";
              for (const file of folderFiles.get(module.id) ?? []) {
                const fileId = randomUUID();
                const label = `${folderName} / ${file.name}`;
                this.fileRefs.set(fileId, {
                  courseId,
                  moduleId: module.id,
                  moduleName: label,
                  moduleType: "folder",
                  moduleUrl,
                  expiresAt: Date.now() + FILE_ID_TTL_MS,
                  folderFileUrl: file.url,
                });
                resources.push({
                  fileId,
                  moduleId: module.id,
                  moduleName: label,
                  moduleType: "folder-file",
                  displayName: label,
                  folderName,
                  folderFilePath: file.path,
                  resolvesOnFetch: true,
                });
              }
              continue;
            }

            if ((moduleType !== "resource" && moduleType !== "page") || !moduleUrl) continue;

            const fileId = randomUUID();
            const ref: FileRef = {
              courseId,
              moduleId: module.id,
              moduleName: module.name ?? "Moodle resource",
              moduleType,
              moduleUrl,
              expiresAt: Date.now() + FILE_ID_TTL_MS,
            };
            this.fileRefs.set(fileId, ref);

            resources.push({
              fileId,
              moduleId: module.id,
              moduleName: ref.moduleName,
              moduleType,
              displayName: ref.moduleName,
              resolvesOnFetch: true,
            });
          }

          return {
            id: section.id,
            number: section.section ?? section.number,
            name: section.title ?? section.rawtitle ?? "",
            resources,
            links,
          };
        }),
        fileIdTtlMinutes: FILE_ID_TTL_MS / 60_000,
        note: "File IDs represent visible Moodle resource/page activities or files linked from visible folders/labels; content is fetched only after explicit selection.",
        ...(state.incomplete ? { incomplete: state.incomplete } : {}),
      };
    });
  }

  /** List the Panopto lecture recordings embedded in a course's Moodle page. */
  async recordings(courseId: number) {
    const startedAt = Date.now();
    return this.lifecycle.run(async () => {
      const listing = await this.panoptoListingWithin(courseId, startedAt);
      return {
        courseId,
        recordingCount: listing.recordings.length,
        recordings: listing.recordings,
        note: "Use moodle_recording_transcript with a recordingId to read a recording's captions. Captions are Panopto's automatic transcription and may contain errors.",
      };
    });
  }

  /** Fetch one recording's captions as timestamped text. The recording must belong to this course's Panopto folder. */
  async recordingTranscript(courseId: number, recordingId: string, maxChars: number) {
    const startedAt = Date.now();
    return this.lifecycle.run(async () => {
      if (!isPanoptoId(recordingId)) throw new Error("recordingId must be a recording ID returned by moodle_recordings.");
      let listing = await this.panoptoListingWithin(courseId, startedAt);
      let recording = listing.recordings.find((candidate) => candidate.recordingId === recordingId.toLowerCase());
      if (!recording) {
        // A caller may hold an older recording ID while the ten-minute cache is
        // fresh. Refresh once before rejecting it as outside this course.
        listing = await this.panoptoListingWithin(courseId, startedAt, true);
        recording = listing.recordings.find((candidate) => candidate.recordingId === recordingId.toLowerCase());
      }
      if (!recording) throw new Error("That recording is not in this course's Panopto folder. Call moodle_recordings again.");
      // Panopto's HasCaptions flag is false for recordings that do have
      // automatic transcripts, so always ask for the captions.
      let fetched = await this.panoptoTranscript(listing, recording.recordingId);
      if (fetched.kind === "signed-out") {
        // The browser lost its Panopto session (reopened after idling, or the
        // cookie expired). A fresh listing repeats the LTI launch that signs
        // the browser in to Panopto again; then try once more.
        console.error(`[panopto] transcript signed out course=${courseId}; relaunching`);
        this.panoptoCookies = [];
        listing = await this.panoptoListingWithin(courseId, startedAt, true);
        fetched = await this.panoptoTranscript(listing, recording.recordingId);
      }
      if (fetched.kind === "signed-out" || fetched.kind === "unconfirmed") {
        throw new Error(
          fetched.kind === "signed-out"
            ? "Panopto did not accept the connector's session, so this recording's captions could not be read. This is not evidence that the recording has no captions. Call the same tool again in a minute."
            : "Panopto did not confirm access to this recording, so its captions could not be read. This is not evidence that the recording has no captions. Call the same tool again shortly.",
        );
      }
      if (fetched.kind === "no-captions") {
        return {
          courseId,
          recording,
          captionsAvailable: false,
          transcript: "",
          truncated: false,
          note: "Panopto has no caption text for this recording (access was confirmed). This says nothing about what was said in the lecture; do not conclude the lecturer said nothing.",
        };
      }

      const { text, cueCount } = srtToTranscript(fetched.srt);
      const truncated = text.length > maxChars;
      return {
        courseId,
        recording,
        captionsAvailable: true,
        cueCount,
        truncated,
        transcript: truncated ? `${text.slice(0, maxChars)}\n[truncated]` : text,
        note: "Automatic Panopto captions; speaker labels and wording may be inaccurate.",
      };
    });
  }

  /**
   * Read the signed-in student's own Moodle user grade report for one enrolled
   * course. Read-only: one paced page load, nothing cached or persisted.
   */
  async courseGrades(courseId: number): Promise<CourseGradeReport> {
    return this.lifecycle.run(async () => {
      if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new Error("courseId must be a positive Moodle course ID.");
      const enrolled = await this.courses();
      if (!enrolled.some((course) => course.id === courseId)) {
        throw new Error(
          `Course ${courseId} is not one of your enrolled Moodle courses. Call moodle_courses for valid course IDs.`,
        );
      }
      const snapshot = await this.gradeReportSnapshot(courseId);
      const report = buildCourseGradeReport(snapshot, {
        courseId,
        siteUrl: this.config.siteUrl,
        retrievedAt: new Date().toISOString(),
      });
      if (report.status === "unavailable") return report;
      try {
        report.coverage = computeGradeCoverage(report, await this.visibleActivities(courseId));
      } catch {
        report.coverage = {
          status: "unavailable",
          gradedTypeActivityCount: 0,
          missingFromReport: [],
          note: "The course activity list could not be read, so the report was not checked against it.",
        };
      }
      return report;
    });
  }

  /**
   * Read the signed-in student's own result from each selected quiz's view page
   * in an enrolled course. Only visible quiz activities of that course are
   * accepted; at most MAX_QUIZZES_PER_CALL pages are read per call, paced like
   * other page reads. Nothing is started, reviewed, cached or persisted.
   */
  async quizResults(courseId: number, quizIds?: number[]) {
    return this.lifecycle.run(async () => {
      if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new Error("courseId must be a positive Moodle course ID.");
      const enrolled = await this.courses();
      if (!enrolled.some((course) => course.id === courseId)) {
        throw new Error(
          `Course ${courseId} is not one of your enrolled Moodle courses. Call moodle_courses for valid course IDs.`,
        );
      }
      const quizzes = (await this.visibleActivities(courseId)).filter((activity) => activity.type === "quiz");
      let selected = quizzes;
      const warnings: string[] = [];
      if (quizIds && quizIds.length > 0) {
        const byId = new Map(quizzes.map((quiz) => [quiz.moduleId, quiz]));
        const unknown = quizIds.filter((id) => !byId.has(id));
        if (unknown.length > 0) {
          throw new Error(
            `Not visible quiz activities in course ${courseId}: ${unknown.join(", ")}. Call moodle_quiz_results without quizIds, or moodle_course_outline, for this course's quiz IDs.`,
          );
        }
        selected = [...new Set(quizIds)].map((id) => byId.get(id)!);
      }
      if (selected.length > MAX_QUIZZES_PER_CALL) {
        warnings.push(
          `This course has ${selected.length} visible quizzes; only the first ${MAX_QUIZZES_PER_CALL} were read. Pass quizIds to read others.`,
        );
        selected = selected.slice(0, MAX_QUIZZES_PER_CALL);
      }

      const results: QuizResult[] = [];
      for (const quiz of selected) {
        const url = quizViewUrl(this.config.siteUrl, quiz.moduleId);
        try {
          const snapshot = await this.quizPageSnapshot(url);
          results.push(parseQuizPage(snapshot, { moduleId: quiz.moduleId, name: quiz.name, url }));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // Authentication or Cloudflare failures affect every quiz; surface them.
          if (/not authenticated|not usable|has expired|cloudflare|browser check/i.test(message)) throw error;
          results.push({
            moduleId: quiz.moduleId,
            name: quiz.name,
            url,
            status: "unavailable",
            quizGrade: null,
            attempts: [],
            reason: `The quiz page could not be read: ${message.slice(0, 200)}`,
            warnings: [],
          });
        }
      }

      return {
        courseId,
        source: {
          provider: "moodle" as const,
          page: "mod/quiz/view.php",
          retrievedAt: new Date().toISOString(),
          transport: "browser-session" as const,
        },
        visibleQuizCount: quizzes.length,
        quizzes: results,
        warnings,
        notes: [...QUIZ_RESULTS_NOTES],
      };
    });
  }

  /**
   * Search activity names, section names and label text across the student's
   * enrolled courses (or the given subset) in one call. Each course costs one
   * course-state read, reusing the same cache and pacing as outlines. Courses
   * not reached within the time budget, or that fail, are reported rather than
   * silently treated as having no matches.
   */
  async findActivity(input: { query: string; courseIds?: number[] | undefined; modnames?: string[] | undefined; limit: number }) {
    return this.lifecycle.run(async () => {
      const query = input.query.trim();
      if (!query) throw new Error("query must not be empty.");
      const enrolled = (await this.courses()).filter((course): course is typeof course & { id: number } => typeof course.id === "number");
      let targets = enrolled;
      if (input.courseIds && input.courseIds.length > 0) {
        const known = new Set(enrolled.map((course) => course.id));
        const unknown = input.courseIds.filter((id) => !known.has(id));
        if (unknown.length > 0) {
          throw new Error(
            `Not enrolled Moodle courses: ${unknown.join(", ")}. Call moodle_courses for valid course IDs, or omit courseIds to search all of them.`,
          );
        }
        const wanted = new Set(input.courseIds);
        targets = enrolled.filter((course) => wanted.has(course.id));
      }
      // Search current courses first so a time budget never skips them.
      const nowSeconds = Date.now() / 1000;
      const ended = (course: object) => {
        const endDate = (course as { endDate?: unknown }).endDate;
        return typeof endDate === "number" && endDate > 0 && endDate < nowSeconds;
      };
      targets = [...targets].sort((a, b) => Number(ended(a)) - Number(ended(b)));

      const started = Date.now();
      const activities: SearchableActivity[] = [];
      const skipped: Array<{ courseId: number; shortname: string }> = [];
      const failed: Array<{ courseId: number; shortname: string; reason: string }> = [];
      const partial: Array<{ courseId: number; shortname: string; missingSections: number[] }> = [];
      let searched = 0;
      for (const course of targets) {
        const shortname = course.shortname ?? String(course.id);
        if (Date.now() - started > FIND_ACTIVITY_BUDGET_MS) {
          skipped.push({ courseId: course.id, shortname });
          continue;
        }
        let state: CourseState;
        try {
          state = await this.courseState(course.id, { renderedLabels: false });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (SESSION_FAILURE.test(message)) throw error;
          failed.push({ courseId: course.id, shortname, reason: message.slice(0, 200) });
          continue;
        }
        searched += 1;
        if (state.incomplete) partial.push({ courseId: course.id, shortname, missingSections: state.incomplete.missingSections });
        const sectionsById = new Map<number, CourseStateSection>();
        const sectionsByNumber = new Map<number, CourseStateSection>();
        for (const section of state.section) {
          if (section.id !== undefined) sectionsById.set(section.id, section);
          const number = section.section ?? section.number;
          if (number !== undefined) sectionsByNumber.set(number, section);
        }
        for (const module of state.cm) {
          if (typeof module.id !== "number" || module.uservisible === false || module.visible === false) continue;
          const section = (module.sectionid !== undefined ? sectionsById.get(module.sectionid) : undefined)
            ?? (module.sectionnumber !== undefined ? sectionsByNumber.get(module.sectionnumber) : undefined);
          const type = module.module ?? module.modname ?? "unknown";
          activities.push({
            courseId: course.id,
            courseShortname: shortname,
            courseName: course.fullname ?? shortname,
            sectionNumber: module.sectionnumber ?? section?.section ?? section?.number,
            sectionName: section?.title ?? section?.rawtitle ?? "",
            moduleId: module.id,
            name: module.name ?? "",
            type,
            url: safeSameSiteUrl(module.url, this.config.siteUrl),
            text: type === "label" ? `${module.name ?? ""} ${module.description ?? ""}` : module.description ?? "",
            completion: module.completion ?? UNKNOWN_COMPLETION,
          });
        }
      }

      const results = searchActivities(activities, query, { modnames: input.modnames, limit: input.limit })
        .map(({ score: _score, completion, ...match }) => ({
          ...match,
          ...(match.type !== "label" ? { completion: outlineCompletion(completion) } : {}),
        }));
      const incomplete = skipped.length > 0 || failed.length > 0 || partial.length > 0;
      return {
        query,
        searchedCourses: searched,
        totalCourses: targets.length,
        resultCount: results.length,
        results,
        ...(incomplete
          ? {
              incomplete: {
                ...(skipped.length > 0 ? { notSearched: skipped, reason: "Time budget reached; pass courseIds to search these." } : {}),
                ...(failed.length > 0 ? { failed } : {}),
                ...(partial.length > 0 ? { partialCourses: partial } : {}),
              },
            }
          : {}),
        notes: [
          "Matches activity names first, then section names, then label text. No matches in a searched course means none of its visible activities, sections or labels contain every query word.",
          COMPLETION_NOTE,
        ],
      };
    });
  }

  /** What changed in the student's current courses since a time, through Moodle's page API (file names need the app token). */
  async changes(input: ChangesInput) {
    return this.lifecycle.run(() => collectChanges({
      courses: async () => (await this.courses()).map((course) => ({
        id: course.id as number,
        shortname: course.shortname ?? "",
        fullname: course.fullname ?? "",
        startDate: "startDate" in course ? course.startDate : undefined,
        endDate: "endDate" in course ? course.endDate : undefined,
      })),
      checkUpdates: async (courseId, moduleIds, since) =>
        updateCheckFrom(await this.ajax<unknown>("core_course_check_updates", {
          courseid: courseId,
          tocheck: moduleIds.map((id) => ({ contextlevel: "module", id, since })),
        })),
      modules: async (courseId) => {
        const outline = await this.outline(courseId);
        return {
          modules: outline.sections.flatMap((section) => section.modules.map((module) => ({
            id: module.id as number,
            name: module.name,
            type: module.type,
            url: module.url,
            sectionNumber: section.number,
            sectionName: section.name,
            dates: module.dates,
          }))),
          // Rendered pages that didn't load: their activities can't be asked about.
          ...(outline.incomplete ? { missingSections: outline.incomplete.missingSections } : {}),
        };
      },
      // A blocked page API or an expired or challenged session affects every course: stop and say so.
      isFatal: (error) => isDataEndpointBlocked(error) || SESSION_FAILURE.test(error instanceof Error ? error.message : String(error)),
    }, input));
  }

  /**
   * Read recent posts from one enrolled course's Announcements forum: the
   * discussion list page, then the opening post of each recent discussion, all
   * paced like other page reads. Only forums named as announcements/news are
   * read. Nothing is posted, subscribed, marked or stored.
   */
  async announcements(courseId: number, options: { sinceDays: number; limit: number }) {
    return this.lifecycle.run(async () => {
      if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new Error("courseId must be a positive Moodle course ID.");
      const enrolled = await this.courses();
      if (!enrolled.some((course) => course.id === courseId)) {
        throw new Error(
          `Course ${courseId} is not one of your enrolled Moodle courses. Call moodle_courses for valid course IDs.`,
        );
      }
      const forums = (await this.visibleActivities(courseId)).filter((activity) => activity.type === "forum");
      const forum = forums.find((candidate) => ANNOUNCEMENT_FORUM_NAME.test(candidate.name));
      const retrievedAt = new Date().toISOString();
      if (!forum) {
        return {
          courseId,
          status: "no-announcements-forum" as const,
          announcements: [] as Announcement[],
          note: forums.length > 0
            ? "This course has forums, but none is named as an Announcements/News forum, so none was read."
            : "This course has no visible forum.",
        };
      }

      const site = new URL(this.config.siteUrl).origin;
      const forumUrl = `${site}/mod/forum/view.php?id=${forum.moduleId}`;
      const listPage = await this.openSessionPage(forumUrl);
      await listPage.evaluate(PAGE_FUNCTION_NAME_SHIM);
      const list: ForumListSnapshot = await listPage.evaluate(extractForumListSnapshot, FORUM_LIST_MAX_DISCUSSIONS);
      const forumInfo = { moduleId: forum.moduleId, name: forum.name, url: forumUrl };
      if (new URL(listPage.url()).pathname !== "/mod/forum/view.php") {
        return {
          courseId,
          forum: forumInfo,
          status: "unavailable" as const,
          announcements: [] as Announcement[],
          note: list.notices[0] ?? "Moodle did not show the forum's discussion list.",
        };
      }

      const cutoff = Date.now() - options.sinceDays * 86_400_000;
      const started = Date.now();
      const announcements: Announcement[] = [];
      const warnings: string[] = [];
      let opened = 0;
      let olderInARow = 0;
      let undated = 0;
      for (const discussion of list.discussions) {
        if (announcements.length >= options.limit) break;
        if (opened >= options.limit + 4 || Date.now() - started > ANNOUNCEMENTS_BUDGET_MS) {
          warnings.push(`Stopped after reading ${opened} discussion pages; ask for fewer days or a smaller limit to see the rest.`);
          break;
        }
        // The list is ordered by latest activity, after any pinned discussions.
        const rowTime = listRowTime(discussion.times);
        if (!discussion.pinned && rowTime !== undefined && rowTime < cutoff) break;

        opened += 1;
        const discussionUrl = `${site}/mod/forum/discuss.php?d=${discussion.discussionId}`;
        let snapshot: DiscussionSnapshot;
        try {
          const page = await this.openSessionPage(discussionUrl);
          await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
          snapshot = await page.evaluate(extractDiscussionSnapshot, ANNOUNCEMENT_BODY_MAX_CHARS);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (SESSION_FAILURE.test(message)) throw error;
          warnings.push(`Discussion ${discussion.discussionId} could not be read: ${message.slice(0, 150)}`);
          continue;
        }
        const announcement = buildAnnouncement(discussion, snapshot, this.config.siteUrl);
        if (!announcement) {
          warnings.push(`Discussion ${discussion.discussionId} showed no readable post.`);
          continue;
        }
        const postedMs = announcement.postedAt ? Date.parse(announcement.postedAt) : undefined;
        if (postedMs === undefined) {
          undated += 1;
        } else if (postedMs < cutoff) {
          if (!discussion.pinned && ++olderInARow >= 2) break;
          continue;
        }
        olderInARow = 0;
        announcements.push(announcement);
      }
      if (undated > 0) warnings.push(`${undated} post(s) had no machine-readable date and were included without date filtering.`);
      announcements.sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));

      return {
        courseId,
        forum: forumInfo,
        status: "ok" as const,
        sinceDays: options.sinceDays,
        source: { provider: "moodle" as const, pages: ["mod/forum/view.php", "mod/forum/discuss.php"], retrievedAt, transport: "browser-session" as const },
        discussionsListed: list.discussions.length,
        announcements,
        warnings,
        notes: [...ANNOUNCEMENT_NOTES],
      };
    });
  }

  /** Visible activities of an enrolled course, from the course-format state (no label scrape). */
  private async visibleActivities(courseId: number): Promise<CourseActivity[]> {
    const state = await this.courseState(courseId, { renderedLabels: false });
    return state.cm
      .filter((module) => typeof module.id === "number" && module.uservisible !== false && module.visible !== false)
      .map((module) => ({
        moduleId: module.id as number,
        type: module.module ?? module.modname ?? "unknown",
        name: module.name ?? "",
      }));
  }

  private async quizPageSnapshot(url: string): Promise<QuizPageSnapshot> {
    const page = await this.openSessionPage(url);
    await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
    return page.evaluate(extractQuizPageSnapshot, QUIZ_MAX_ATTEMPTS_READ);
  }

  /**
   * One paced, Cloudflare-aware load of a same-site Moodle page in the
   * dedicated session, with the same authentication checks as other reads.
   */
  private async openSessionPage(url: string): Promise<Page> {
    const { page } = await this.ensureAuthenticated();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await this.pacedGoto(page, url, {
        waitUntil: attempt === 0 ? "domcontentloaded" : "load",
        timeout: 60_000,
      });
      await waitForBrowserCheck(page);
      if (!isBrowserCheckTitle(await page.title().catch(() => ""))) break;
    }
    if (isBrowserCheckTitle(await page.title().catch(() => ""))) {
      throw new Error(
        "UCL Moodle is still showing its Cloudflare browser check after many quick requests. Wait a minute and retry; you do not need to sign in again.",
      );
    }
    const current = new URL(page.url());
    const expected = new URL(this.config.siteUrl);
    if (current.hostname !== expected.hostname || current.pathname.startsWith("/login/")) {
      this.lastVerifiedAt = 0;
      throw new Error(
        "UCL Moodle browser session is not authenticated. Run `unicosm signin recordings` locally, complete UCL SSO, then retry.",
      );
    }
    if (!(await this.pageHasMoodleSession(page))) {
      this.lastVerifiedAt = 0;
      throw new Error(
        "UCL Moodle browser session is not usable or has expired. Run `unicosm signin recordings` locally to refresh it, then retry.",
      );
    }
    return page;
  }

  private async gradeReportSnapshot(courseId: number): Promise<GradeReportPageSnapshot> {
    const page = await this.openSessionPage(gradeReportUrl(this.config.siteUrl, courseId));
    const current = new URL(page.url());
    await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
    const snapshot = await page.evaluate(extractGradeReportSnapshot, GRADE_REPORT_MAX_ROWS);
    if (current.pathname !== "/grade/report/user/index.php") {
      // Moodle redirected away from the report (for example when the gradebook
      // is hidden from students). Report that instead of parsing another page.
      return { ...snapshot, tablePresent: false, headerColumns: [], rows: [], totalRowCount: 0 };
    }
    return snapshot;
  }

  async fetchResource(fileId: string) {
    return this.lifecycle.run(async () => {
      this.pruneFileRefs();
      const ref = this.fileRefs.get(fileId);
      if (!ref) {
        throw new Error("Unknown or expired fileId. Call moodle_resources again to obtain a fresh fileId.");
      }

      const current = await this.findCurrentResource(ref);
      const moduleUrl = safeSameSiteUrl(current.url, this.config.siteUrl);
      let response: BrowserFetchedResponse;
      if (ref.embeddedFileUrl) {
        const stillLinked = (current.embeddedLinks ?? []).some(
          (link) => link.kind === "file" && link.url === ref.embeddedFileUrl,
        );
        if (!stillLinked) {
          throw new Error("Selected Moodle label file is no longer visible. Call moodle_resources again.");
        }
        response = await this.fetchFileResponse(ref.embeddedFileUrl);
      } else {
        if (!moduleUrl) throw new Error("Selected Moodle resource no longer has a safe same-site URL.");
        response = ref.folderFileUrl
          ? await this.fetchFolderFile(moduleUrl, ref.folderFileUrl)
          : ref.moduleType === "page"
            ? await this.resolvePageResponse(moduleUrl, ref.moduleName)
            : await this.resolveResourceResponse(moduleUrl);
      }
      const contentLength = Number(response.headers["content-length"] ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_RAW_DOWNLOAD_BYTES) {
        throw new Error(
          `Selected Moodle file exceeds the ${MAX_RAW_DOWNLOAD_BYTES / 1024 / 1024} MB raw download limit.`,
        );
      }

      const bytes = response.bytes;
      if (bytes.byteLength > MAX_RAW_DOWNLOAD_BYTES) {
        throw new Error(
          `Selected Moodle file exceeds the ${MAX_RAW_DOWNLOAD_BYTES / 1024 / 1024} MB raw download limit.`,
        );
      }

      const mimeType = normalizeMime(response.headers["content-type"] ?? "application/octet-stream");
      const filename = filenameFromResponse(response, ref.moduleName);
      const uri = `moodle-browser://resource/${encodeURIComponent(fileId)}/${encodeURIComponent(filename)}`;
      const heading = `**${filename}** (${mimeType || "application/octet-stream"}, ${bytes.byteLength} bytes)`;

      if (isTextMime(mimeType) && bytes.byteLength <= TEXT_PREVIEW_BYTES) {
        return {
          content: [
            { type: "text" as const, text: heading },
            {
              type: "resource" as const,
              resource: {
                uri,
                mimeType: mimeType || "text/plain",
                text: bytes.toString("utf8"),
              },
            },
          ],
        };
      }

      return {
        content: [
          { type: "text" as const, text: heading },
          {
            type: "resource" as const,
            resource: {
              uri,
              mimeType: mimeType || "application/octet-stream",
              blob: bytes.toString("base64"),
            },
          },
        ],
      };
    });
  }

  async close(): Promise<void> {
    await this.lifecycle.closeNow();
  }

  private async closeBrowser(): Promise<void> {
    const context = this.context;
    const browser = this.browser;
    this.browser = undefined;
    this.context = undefined;
    this.page = undefined;
    this.opening = undefined;

    if (context) await context.close();
    if (browser?.isConnected()) await browser.close();
  }

  private async courseState(courseId: number, options: { renderedLabels?: boolean } = {}): Promise<CourseState> {
    let raw: unknown;
    try {
      raw = await this.ajax<unknown>("core_courseformat_get_state", {
        courseid: courseId,
      });
    } catch (error) {
      if (!isDataEndpointBlocked(error)) throw error;
      const cached = this.pageStates.get(courseId);
      if (cached && cached.expiresAt > Date.now()) return cached.state;
      const state = await this.courseStateFromPages(courseId);
      // A partial page scan is useful to callers only when labelled as such. It
      // must not become the apparently complete answer for the normal ten-minute
      // cache lifetime; retry the provider on the next call instead.
      if (!state.incomplete) {
        this.pageStates.set(courseId, { state, expiresAt: Date.now() + PAGE_STATE_TTL_MS });
      }
      return state;
    }
    let parsed: unknown = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Moodle course-format state returned invalid JSON.");
      }
    }

    if (!isRecord(parsed)) throw new Error("Moodle course-format state returned an invalid payload.");
    const sections = Array.isArray(parsed.section) ? parsed.section.filter(isRecord) : [];
    const modules = Array.isArray(parsed.cm) ? parsed.cm.filter(isRecord) : [];
    const rawCompletion = modules.map((module) => rawStateCompletion(module));
    const courseHasCompletionData = rawCompletion.some((entry) => entry !== undefined);

    const state: CourseState = {
      course: isRecord(parsed.course) ? parsed.course : undefined,
      section: sections.map((section) => ({
        id: numberField(section, "id"),
        section: numberField(section, "section"),
        number: numberField(section, "number"),
        title: stringField(section, "title"),
        rawtitle: nullableStringField(section, "rawtitle"),
        cmlist: numberArrayField(section, "cmlist"),
        visible: booleanField(section, "visible"),
        sectionurl: safeSameSiteUrl(stringField(section, "sectionurl"), this.config.siteUrl),
      })),
      cm: modules.map((module, index) => ({
        id: numberField(module, "id"),
        name: stringField(module, "name"),
        visible: booleanField(module, "visible"),
        uservisible: booleanField(module, "uservisible"),
        sectionid: numberField(module, "sectionid"),
        sectionnumber: numberField(module, "sectionnumber"),
        module: stringField(module, "module"),
        modname: stringField(module, "modname"),
        url: safeSameSiteUrl(stringField(module, "url"), this.config.siteUrl),
        description: boundedText(stringField(module, "description") ?? "", MAX_LABEL_DESCRIPTION_CHARS),
        completion: completionFromState(rawCompletion[index], courseHasCompletionData),
      })),
    };
    // Internal lookups that only need the activity list (such as finding the
    // Panopto embed) skip the paced rendered-page label scrape.
    return options.renderedLabels === false ? state : this.enrichCourseStateFromRenderedPage(courseId, state);
  }

  private courseContentsFromState(state: CourseState): CourseSection[] {
    const modulesById = new Map<number, CourseStateModule>();
    for (const module of state.cm) {
      if (typeof module.id === "number") modulesById.set(module.id, module);
    }

    return state.section.map((section) => ({
      id: section.id,
      section: section.section ?? section.number,
      name: section.title ?? section.rawtitle ?? "",
      summary: "",
      visible: section.visible,
      modules: (section.cmlist ?? [])
        .map((id) => modulesById.get(id))
        .filter((module): module is CourseStateModule => Boolean(module))
        .map((module) => ({
          id: module.id,
          name: module.name ?? "",
          modname: module.module ?? module.modname ?? "unknown",
          visible: module.visible,
          url: safeSameSiteUrl(module.url, this.config.siteUrl),
          description: module.description ?? "",
          completion: module.completion,
          ...(module.dates && module.dates.length > 0 ? { dates: module.dates } : {}),
        })),
    }));
  }

  private async enrichCourseStateFromRenderedPage(courseId: number, state: CourseState): Promise<CourseState> {
    const labels = state.cm.filter((module) => (module.module ?? module.modname) === "label");
    if (labels.length === 0) return state;

    let details: Map<number, RenderedModuleDetail>;
    try {
      details = await this.renderedModuleDetails(courseId);
    } catch {
      return markCourseStateIncomplete(
        state,
        labels.map((module) => module.sectionnumber).filter((number): number is number => number !== undefined),
        "Rendered Moodle label content could not be verified from the course page.",
      );
    }

    const applyDetail = (module: CourseStateModule): boolean => {
      if (module.id === undefined) return false;
      const detail = details.get(module.id);
      if (!detail || (!detail.description && detail.links.length === 0)) return false;
      if (detail.name) module.name = boundedText(detail.name, MAX_LABEL_NAME_CHARS);
      module.description = boundedText(detail.description, MAX_LABEL_DESCRIPTION_CHARS);
      module.embeddedLinks = normalizeEmbeddedLinks(detail.links, this.config.siteUrl);
      return true;
    };

    // One-section-per-page courses render only General on course/view.php.
    // Fetch at most one paced page for each section that still has unresolved
    // labels, never one request per label.
    const missingBySection = new Map<number, CourseStateModule[]>();
    for (const module of labels) {
      if (applyDetail(module) || module.sectionnumber === undefined) continue;
      const group = missingBySection.get(module.sectionnumber) ?? [];
      group.push(module);
      missingBySection.set(module.sectionnumber, group);
    }
    for (const [sectionNumber, modules] of missingBySection) {
      const sectionId = modules.find((module) => module.sectionid !== undefined)?.sectionid;
      try {
        const sectionDetails = await this.renderedSectionModuleDetails(
          courseId,
          sectionId,
          sectionNumber,
        );
        for (const [id, detail] of sectionDetails) details.set(id, detail);
        for (const module of modules) applyDetail(module);
      } catch {
        // The final pass below reports only sections that remain unresolved.
      }
    }

    const missingSections = labels
      .filter((module) => !applyDetail(module))
      .map((module) => module.sectionnumber)
      .filter((number): number is number => number !== undefined);
    applyRenderedExtras(state.cm, details);
    if (missingSections.length > 0) {
      return markCourseStateIncomplete(
        state,
        missingSections,
        "Some rendered Moodle labels were absent from their verified course or section page, so their text or links may be missing.",
      );
    }
    return state;
  }

  private async renderedModuleDetails(courseId: number): Promise<Map<number, RenderedModuleDetail>> {
    const cached = this.renderedCourseDetails.get(courseId);
    if (cached && cached.expiresAt > Date.now()) return cached.details;

    const { page } = await this.ensureAuthenticated();
    const courseUrl = new URL("/course/view.php", `${this.config.siteUrl}/`);
    courseUrl.searchParams.set("id", String(courseId));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await this.pacedGoto(page, courseUrl.toString(), {
        waitUntil: attempt === 0 ? "domcontentloaded" : "load",
        timeout: 60_000,
      });
      await waitForBrowserCheck(page);
      if (!isBrowserCheckTitle(await page.title().catch(() => ""))) break;
    }
    if (isBrowserCheckTitle(await page.title().catch(() => ""))) {
      throw new Error("Moodle course page remained behind its browser check.");
    }

    const snapshot = await this.readRenderedPageSnapshot(page);
    const details = snapshot.details;
    this.renderedCourseDetails.set(courseId, {
      details,
      sectionDetails: new Map(),
      expiresAt: Date.now() + PAGE_STATE_TTL_MS,
    });
    return details;
  }

  private async renderedSectionModuleDetails(
    courseId: number,
    sectionId: number | undefined,
    sectionNumber: number,
  ): Promise<Map<number, RenderedModuleDetail>> {
    const cache = this.renderedCourseDetails.get(courseId);
    const cached = cache?.sectionDetails.get(sectionNumber);
    if (cache && cache.expiresAt > Date.now() && cached) return cached;

    const { page } = await this.ensureAuthenticated();
    const load = async (url: URL) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await this.pacedGoto(page, url.toString(), {
          waitUntil: attempt === 0 ? "domcontentloaded" : "load",
          timeout: 60_000,
        });
        await waitForBrowserCheck(page);
        if (!isBrowserCheckTitle(await page.title().catch(() => ""))) break;
      }
      if (isBrowserCheckTitle(await page.title().catch(() => ""))) {
        throw new Error("Moodle section page remained behind its browser check.");
      }
      return this.readRenderedPageSnapshot(page);
    };

    let snapshot: Awaited<ReturnType<typeof this.readRenderedPageSnapshot>> | undefined;
    if (sectionId !== undefined) {
      const sectionUrl = new URL("/course/section.php", `${this.config.siteUrl}/`);
      sectionUrl.searchParams.set("id", String(sectionId));
      try {
        const candidate = await load(sectionUrl);
        if (candidate.sections.some((section) => section.id === sectionId || section.number === sectionNumber)) {
          snapshot = candidate;
        }
      } catch {
        // Moodle versions/course formats without course/section.php use the
        // numbered course view fallback below.
      }
    }

    if (!snapshot) {
      const fallbackUrl = new URL("/course/view.php", `${this.config.siteUrl}/`);
      fallbackUrl.searchParams.set("id", String(courseId));
      fallbackUrl.searchParams.set("section", String(sectionNumber));
      const candidate = await load(fallbackUrl);
      if (!candidate.sections.some((section) => section.number === sectionNumber)) {
        throw new Error("Moodle section page did not render the requested section.");
      }
      snapshot = candidate;
    }

    const activeCache = this.renderedCourseDetails.get(courseId);
    if (activeCache && activeCache.expiresAt > Date.now()) {
      activeCache.sectionDetails.set(sectionNumber, snapshot.details);
      for (const [id, detail] of snapshot.details) activeCache.details.set(id, detail);
    }
    return snapshot.details;
  }

  private async readRenderedPageSnapshot(page: Page): Promise<{
    details: Map<number, RenderedModuleDetail>;
    sections: Array<{ id?: number | undefined; number?: number | undefined }>;
  }> {
    await installActivityExtras(page);
    const snapshot = await page.evaluate(() => {
      const extrasOf = (globalThis as unknown as {
        __uclActivityExtras?: (item: Element) => { completion: unknown; dates: string[] };
      }).__uclActivityExtras;
      const clean = (element: Element | null) => {
        if (!element) return "";
        const copy = element.cloneNode(true) as Element;
        copy.querySelectorAll("script, style, .accesshide, .sr-only, .visually-hidden").forEach((hidden) => hidden.remove());
        return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
      };
      const details = new Map<number, {
        id: number;
        name: string;
        description: string;
        links: Array<{ name: string; href: string }>;
        extras?: { completion: unknown; dates: string[] } | undefined;
      }>();
      const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-for="cmitem"], li.activity, .activity-item[data-id]'));
      for (const item of nodes) {
        const id = Number(item.getAttribute("data-id") ?? (item.id.match(/\d+$/)?.[0] ?? ""));
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        const type = item.getAttribute("data-modtype")
          || item.getAttribute("data-activitytype")
          || Array.from(item.classList).find((name) => name.startsWith("modtype_"))?.slice("modtype_".length)
          || "";
        const content = type === "label"
          ? item.querySelector(".activity-altcontent, .contentwithoutlink, .no-overflow")
          : null;
        const description = clean(content);
        const name = type === "label"
          ? description
          : clean(item.querySelector(".instancename, .activityname, [data-activityname]"));
        const links = Array.from((content ?? item).querySelectorAll<HTMLAnchorElement>("a[href]"))
          .map((anchor) => ({ name: clean(anchor) || anchor.getAttribute("title") || "Link", href: anchor.href }));
        let extras: { completion: unknown; dates: string[] } | undefined;
        try {
          extras = type === "label" || !extrasOf ? undefined : extrasOf(item);
        } catch {
          extras = undefined;
        }
        const current = details.get(id);
        if (!current || description.length > current.description.length) {
          details.set(id, { id, name, description, links, extras: extras ?? current?.extras });
        } else if (!current.extras && extras) {
          current.extras = extras;
        }
      }
      const sections = Array.from(document.querySelectorAll<HTMLElement>('[data-for="section"], li.section'))
        .map((section) => {
          const rawId = section.getAttribute("data-id") ?? section.getAttribute("data-sectionid");
          const rawNumber = section.getAttribute("data-number") ?? section.id.match(/^section-(\d+)$/)?.[1];
          const id = rawId && /^\d+$/.test(rawId) ? Number(rawId) : undefined;
          const number = rawNumber && /^\d+$/.test(rawNumber) ? Number(rawNumber) : undefined;
          return { id, number };
        });
      return { details: [...details.values()], sections };
    });

    const details = new Map<number, RenderedModuleDetail>();
    for (const detail of snapshot.details) {
      if (!Number.isSafeInteger(detail.id) || detail.id <= 0) continue;
      details.set(detail.id, {
        id: detail.id,
        name: boundedText(detail.name, MAX_LABEL_NAME_CHARS),
        description: boundedText(detail.description, MAX_LABEL_DESCRIPTION_CHARS),
        links: detail.links,
        ...(detail.extras ? { extras: detail.extras as RenderedActivityExtras } : {}),
      });
    }
    return { details, sections: snapshot.sections };
  }

  private dataEndpointBlockedUntil = 0;

  private async ajax<T>(methodname: string, args: Record<string, unknown>): Promise<T> {
    // While Cloudflare guards the data endpoint, go straight to the page-based
    // fallback instead of paying for a doomed request and retry every call.
    // UCL_MOODLE_FORCE_PAGE_FALLBACK=1 forces that path for local testing.
    if (Date.now() < this.dataEndpointBlockedUntil || process.env.UCL_MOODLE_FORCE_PAGE_FALLBACK === "1") {
      throw new Error("MOODLE_AJAX_NOT_JSON: Moodle's data endpoint is currently behind Cloudflare's check.");
    }
    try {
      return await this.ajaxWithRetry<T>(methodname, args);
    } catch (error) {
      if (isDataEndpointBlocked(error)) this.dataEndpointBlockedUntil = Date.now() + PAGE_STATE_TTL_MS;
      throw error;
    }
  }

  private async ajaxWithRetry<T>(methodname: string, args: Record<string, unknown>): Promise<T> {
    try {
      return await this.ajaxOnce<T>(methodname, args);
    } catch (error) {
      // UCL Moodle sits behind Cloudflare; an AJAX call can occasionally get an
      // HTML interstitial instead of JSON. ensureAuthenticated() reloads the
      // dashboard (clearing the check) before the single retry.
      const message = error instanceof Error ? error.message : String(error);
      if (!/MOODLE_AJAX_NOT_JSON/.test(message)) throw error;
      return await this.ajaxOnce<T>(methodname, args, true);
    }
  }

  private async ajaxOnce<T>(methodname: string, args: Record<string, unknown>, forceReload = false): Promise<T> {
    const { page } = await this.ensureAuthenticated(forceReload);
    const expectedHost = new URL(this.config.siteUrl).hostname;

    return page.evaluate(
      async ({ methodname, args, expectedHost }) => {
        if (window.location.hostname !== expectedHost) {
          throw new Error("Browser session is not currently on the Moodle host.");
        }

        const maybeM = (window as unknown as { M?: { cfg?: { sesskey?: string } } }).M;
        const sesskey = maybeM?.cfg?.sesskey;
        if (!sesskey) throw new Error("Authenticated Moodle page did not expose a sesskey.");

        const endpoint = `/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(methodname)}`;
        const response = await fetch(endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "XMLHttpRequest",
          },
          body: JSON.stringify([{ index: 0, methodname, args }]),
        });

        const rawText = await response.text();
        let parsedPayload: unknown;
        try {
          parsedPayload = JSON.parse(rawText);
        } catch {
          throw new Error(`MOODLE_AJAX_NOT_JSON: Moodle AJAX returned a non-JSON page (HTTP ${response.status}).`);
        }
        const payload = parsedPayload as Array<{
          error?: boolean;
          data?: unknown;
          exception?: { message?: string; errorcode?: string };
        }>;
        const first = payload?.[0];

        if (!response.ok) throw new Error(`Moodle AJAX HTTP ${response.status}.`);
        if (!first) throw new Error("Moodle AJAX returned an empty response.");
        if (first.error) {
          throw new Error(
            first.exception?.message ?? first.exception?.errorcode ?? `Moodle AJAX method ${methodname} failed.`,
          );
        }
        return first.data as T;
      },
      { methodname, args, expectedHost },
    );
  }

  private async ensureAuthenticated(forceReload = false): Promise<{
    context: BrowserContext;
    page: Page;
  }> {
    const opened = await this.ensureOpen();
    if (!forceReload && Date.now() - this.lastVerifiedAt < SESSION_REUSE_MS && (await this.pageHasMoodleSession(opened.page))) {
      return opened;
    }
    const dashboardUrl = new URL("/my/courses.php", `${this.config.siteUrl}/`).toString();

    await this.pacedGoto(opened.page, dashboardUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await waitForBrowserCheck(opened.page);
    const current = new URL(opened.page.url());
    const expected = new URL(this.config.siteUrl);
    if (current.hostname !== expected.hostname || current.pathname.startsWith("/login/")) {
      throw new Error(
        "UCL Moodle browser session is not authenticated. Run `unicosm signin recordings` locally, complete UCL SSO, then retry.",
      );
    }

    const authenticated = await opened.page.evaluate(() => {
      const bodyClass = document.body?.className ?? "";
      const courseLinkCount = document.querySelectorAll('a[href*="/course/view.php?id="]').length;
      const hasLogoutLink = Boolean(document.querySelector('a[href*="/login/logout.php"]'));
      const hasUserMenu = Boolean(
        document.querySelector('[data-region="user-menu"], .usermenu, [aria-label*="user" i][aria-haspopup="true"]'),
      );
      const maybeM = (
        window as unknown as {
          M?: {
            cfg?: { sesskey?: string | null; userid?: string | number | null };
          };
        }
      ).M;
      return {
        notLoggedIn: bodyClass.split(/\s+/).includes("notloggedin"),
        hasSesskey: typeof maybeM?.cfg?.sesskey === "string" && maybeM.cfg.sesskey.length > 0,
        hasUserId: maybeM?.cfg?.userid !== undefined && maybeM.cfg.userid !== null,
        hasLogoutLink,
        hasUserMenu,
        courseLinkCount,
      };
    });

    const hasIdentitySignal =
      authenticated.hasUserId ||
      authenticated.hasLogoutLink ||
      authenticated.hasUserMenu ||
      authenticated.courseLinkCount > 0;

    if (authenticated.notLoggedIn || !authenticated.hasSesskey || !hasIdentitySignal) {
      const title = await opened.page.title().catch(() => "");
      if (isBrowserCheckTitle(title)) {
        // Not a sign-out: UCL's Cloudflare check is still showing. Say so, so
        // the assistant does not ask the user to sign in again.
        throw new Error("UCL Moodle is still showing its Cloudflare browser check after many quick requests. Wait a minute and retry; you do not need to sign in again.");
      }
      throw new Error(
        "UCL Moodle browser session is not usable or has expired " +
          `(signals: sesskey=${authenticated.hasSesskey}, user=${authenticated.hasUserId}, ` +
          `logout=${authenticated.hasLogoutLink}, userMenu=${authenticated.hasUserMenu}, ` +
          `courseLinks=${authenticated.courseLinkCount}). ` +
          "Run `unicosm signin recordings` locally to refresh it, then retry.",
      );
    }

    this.lastVerifiedAt = Date.now();
    return opened;
  }

  private async ensureOpen(): Promise<{ context: BrowserContext; page: Page }> {
    if (this.context && this.page && !this.page.isClosed()) {
      return { context: this.context, page: this.page };
    }
    if (this.opening) return this.opening;
    if (!this.profileExists) {
      throw new Error(
        "No UCL Moodle browser authentication state exists. Run `unicosm signin recordings` locally first.",
      );
    }

    this.opening = (async () => {
      const storageState = browserStorageStatePath(this.config.profileDirectory);
      if (fs.existsSync(storageState)) {
        const browser = await chromium.launch({
          ...launchTarget(this.config.channel),
          headless: this.config.headless,
        });
        try {
          const context = await browser.newContext({
            storageState,
            viewport: null,
          });
          await this.restorePanoptoCookies(context);
          const page = await context.newPage();
          this.browser = browser;
          this.context = context;
          this.page = page;
          return { context, page };
        } catch (error) {
          await browser.close();
          throw error;
        }
      }

      const context = await chromium.launchPersistentContext(this.config.profileDirectory, {
        ...launchTarget(this.config.channel),
        headless: this.config.headless,
        viewport: null,
      });
      await this.restorePanoptoCookies(context);
      const page = context.pages()[0] ?? (await context.newPage());
      this.context = context;
      this.page = page;
      return { context, page };
    })();

    try {
      return await this.opening;
    } finally {
      this.opening = undefined;
    }
  }

  private async restorePanoptoCookies(context: BrowserContext): Promise<void> {
    if (this.panoptoCookies.length === 0) return;
    // Expired or rejected cookies only cost a fresh LTI launch later.
    await context.addCookies(this.panoptoCookies).catch(() => undefined);
  }

  private async findCurrentResource(ref: FileRef): Promise<CourseStateModule> {
    const state = await this.courseState(ref.courseId);
    const module = state.cm.find((candidate) => candidate.id === ref.moduleId);
    if (!module || (module.module ?? module.modname) !== ref.moduleType) {
      throw new Error("Selected Moodle resource is no longer visible in the course. Call moodle_resources again.");
    }
    return module;
  }

  /**
   * Open the course section holding the Panopto embed. Its LTI launch signs the
   * browser in to Panopto with the Moodle session; the session list then comes
   * from the embed frame's own Panopto origin.
   */
  /**
   * Return the course's Panopto listing, but never hold a tool call past
   * PANOPTO_SOFT_DEADLINE_MS from when it started. MCP clients give up on a
   * call after about 60 s, and a cold start (browser launch, Moodle session,
   * then the 25-35 s LTI launch) can exceed that. The listing keeps loading as
   * one shared in-flight job, so the caller's retry joins it or hits the cache.
   */
  private async panoptoListingWithin(courseId: number, startedAt: number, forceRefresh = false): Promise<PanoptoListing> {
    const cached = this.panoptoListings.get(courseId);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached;

    return await joinWithSoftDeadline(
      this.panoptoInflight,
      courseId,
      // Run under the idle lifecycle so the browser stays open while the job
      // outlives the call that started it.
      () => this.lifecycle.run(async () => {
        const jobStartedAt = Date.now();
        console.error(`[panopto] listing job started course=${courseId}`);
        try {
          const listing = await this.panoptoListing(courseId, forceRefresh);
          console.error(`[panopto] listing job done course=${courseId} recordings=${listing.recordings.length} ms=${Date.now() - jobStartedAt}`);
          return listing;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[panopto] listing job failed course=${courseId} ms=${Date.now() - jobStartedAt}: ${message.slice(0, 300).replace(/https?:\/\/\S+/g, "<url>")}`);
          throw error;
        }
      }),
      PANOPTO_SOFT_DEADLINE_MS - (Date.now() - startedAt),
      PANOPTO_STILL_LOADING,
    );
  }

  private async panoptoListing(courseId: number, forceRefresh = false): Promise<PanoptoListing> {
    const cached = this.panoptoListings.get(courseId);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached;

    const stageStart = Date.now();
    const stage = (name: string) => console.error(`[panopto] course=${courseId} ${name} +${Date.now() - stageStart}ms`);
    const state = await this.courseState(courseId, { renderedLabels: false });
    stage("course state");
    const embed = state.cm.find((module) =>
      (module.module ?? module.modname) === "panoptocourseembed" && module.uservisible !== false);
    if (!embed || typeof embed.sectionid !== "number") {
      throw new Error("This Moodle course has no visible Panopto lecture recordings.");
    }

    const { page } = await this.ensureAuthenticated();
    const sectionUrl = new URL("/course/section.php", `${this.config.siteUrl}/`);
    sectionUrl.searchParams.set("id", String(embed.sectionid));
    const deadline = Date.now() + PANOPTO_LISTING_DEADLINE_MS;
    let discovered: { frame: import("playwright-core").Frame; info: ReturnType<typeof panoptoListFrameInfo> } | undefined;

    for (let attempt = 0; attempt < 2 && !discovered; attempt += 1) {
      const remainingBeforeNavigation = deadline - Date.now();
      if (remainingBeforeNavigation <= 10_000) break;
      try {
        await this.pacedGoto(page, sectionUrl.toString(), {
          waitUntil: "domcontentloaded",
          timeout: Math.min(15_000, remainingBeforeNavigation - 8_000),
        });
      } catch {
        stage(`attempt ${attempt} navigation timed out`);
        // A slow outer document can time out after it has already committed;
        // frame discovery below can still observe the LTI launch.
      }
      await waitForBrowserCheck(page, Math.min(5_000, Math.max(1_000, deadline - Date.now() - 8_000)));
      await page.waitForLoadState("load", {
        timeout: Math.min(8_000, Math.max(1_000, deadline - Date.now() - 8_000)),
      }).catch(() => undefined);

      const remainingForFrames = deadline - Date.now() - 8_000;
      if (remainingForFrames <= 0) break;
      discovered = await waitForPanoptoListFrame(
        page,
        // Live LTI launches routinely take 25-35 s, so give the first launch
        // most of the budget rather than restarting it early; the retry only
        // runs when that attempt left enough time.
        Math.min(attempt === 0 ? 35_000 : 25_000, remainingForFrames),
      );
      stage(`attempt ${attempt} frame ${discovered ? "found" : "not found"}`);
      // The loop's second navigation is the single deliberate retry.
    }
    if (!discovered?.info) {
      throw new Error("The Panopto recordings list did not load from Moodle after one retry. Try again shortly.");
    }

    const { frame, info } = discovered;
    const fetchTimeoutMs = Math.max(1_000, Math.min(8_000, deadline - Date.now()));
    const rows = await frame.evaluate(async ({ folderId, timeoutMs }) => {
      const collected: unknown[] = [];
      for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const response = await fetch("/Panopto/Services/Data.svc/GetSessions", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ queryParameters: {
            query: null, sortColumn: 1, sortAscending: false, maxResults: 100, page: pageIndex,
            startDate: null, endDate: null, folderID: folderId, bookmarked: false, getFolderData: true,
            isSharedWithMe: false, isSubscriptionsPage: false, includeArchived: true,
            includeArchivedStateCount: true, sessionListOnlyArchived: false, includePlaylists: true,
          } }),
        });
        clearTimeout(timer);
        if (!response.ok) throw new Error(`Panopto session list failed with HTTP ${response.status}.`);
        const body = await response.json() as { d?: { Results?: unknown[]; TotalNumber?: number } };
        const results = body.d?.Results ?? [];
        collected.push(...results);
        if (results.length < 100 || collected.length >= (body.d?.TotalNumber ?? 0)) break;
      }
      return collected;
    }, { folderId: info.folderId, timeoutMs: fetchTimeoutMs });

    const cookies = await page.context().cookies().catch(() => []);
    this.panoptoCookies = cookies.filter((cookie) => isPanoptoHost(cookie.domain.replace(/^\./, "")));

    const listing: PanoptoListing = {
      recordings: summarizeSessions(rows as PanoptoSessionRow[]),
      folderId: info.folderId,
      origin: info.origin,
      expiresAt: Date.now() + PANOPTO_LISTING_TTL_MS,
    };
    this.panoptoListings.set(courseId, listing);
    return listing;
  }

  private async panoptoTranscript(listing: PanoptoListing, recordingId: string): Promise<CaptionFetch> {
    const { context } = await this.ensureOpen();
    const referer = `${listing.origin}/Panopto/Pages/Sessions/List.aspx#folderID=${listing.folderId}`;
    let info = deliveryInfoAccess(0, undefined);
    try {
      const infoResponse = await context.request.post(
        `${listing.origin}/Panopto/Pages/Viewer/DeliveryInfo.aspx`,
        {
          headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: referer },
          data: `deliveryId=${encodeURIComponent(recordingId)}&invocationId=&isLiveNotes=false&refreshAuthCookie=true&isActiveBroadcast=false&isEditing=false&isKollectiveAgentInstalled=false&isEmbed=false&responseType=json`,
          failOnStatusCode: false,
          timeout: 20_000,
        },
      );
      info = deliveryInfoAccess(infoResponse.status(), await infoResponse.json().catch(() => undefined));
    } catch {
      // Access stays "unknown": an empty caption answer then proves nothing.
    }
    if (info.access === "signed-out") return { kind: "signed-out" };

    const bodies: Array<string | undefined> = [];
    for (const language of info.languages) {
      const url = new URL("/Panopto/Pages/Transcription/GenerateSRT.ashx", listing.origin);
      url.searchParams.set("id", recordingId);
      if (language !== null) url.searchParams.set("language", String(language));
      try {
        const response = await context.request.get(url.toString(), {
          headers: { Referer: referer },
          failOnStatusCode: false,
          timeout: 20_000,
        });
        bodies.push(response.ok() ? await response.text() : undefined);
      } catch {
        bodies.push(undefined);
      }
      const result = classifyCaptionFetch(info.access, bodies);
      if (result.kind === "captions") return result;
    }
    return classifyCaptionFetch(info.access, bodies);
  }

  private async pacedGoto(page: Page, url: string, options: Parameters<Page["goto"]>[1]) {
    const wait = this.lastNavigationAt + MIN_NAVIGATION_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastNavigationAt = Date.now();
    return page.goto(url, options);
  }

  /** Enrolled courses from the profile page (used when the data endpoint is blocked). */
  private async coursesFromProfilePage() {
    const { page } = await this.ensureAuthenticated();
    await this.pacedGoto(page, new URL("/user/profile.php", `${this.config.siteUrl}/`).toString(), {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await waitForBrowserCheck(page);
    const links = await page.locator("a[href*='course=']").evaluateAll((anchors) =>
      anchors.map((anchor) => ({
        href: (anchor as HTMLAnchorElement).href,
        text: (anchor.textContent ?? "").replace(/\s+/g, " ").trim(),
      })),
    );
    return coursesFromProfileLinks(links, this.config.siteUrl);
  }

  /**
   * Rebuild the course structure from its section pages. Moodle renders each
   * section's activities into the page HTML, so this needs no data endpoint.
   */
  private async courseStateFromPages(courseId: number): Promise<CourseState> {
    const { page } = await this.ensureAuthenticated();
    const sections: CourseStateSection[] = [];
    const modules: CourseStateModule[] = [];
    const courseUrl = new URL("/course/view.php", `${this.config.siteUrl}/`);
    courseUrl.searchParams.set("id", String(courseId));
    await this.pacedGoto(page, courseUrl.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
    await waitForBrowserCheck(page);

    // Moodle's course index is authoritative for the real (possibly sparse)
    // section numbers. Different formats expose them on section nodes, index
    // entries, section links, or a combination of those surfaces.
    const discovered = await page.evaluate(() => {
      const byNumber = new Map<number, number | undefined>();
      const add = (rawNumber: string | null | undefined, rawId?: string | null) => {
        if (!rawNumber || !/^\d+$/.test(rawNumber)) return;
        const number = Number(rawNumber);
        if (!Number.isSafeInteger(number) || number < 0) return;
        const id = rawId && /^\d+$/.test(rawId) ? Number(rawId) : undefined;
        const current = byNumber.get(number);
        if (!byNumber.has(number) || (current === undefined && Number.isSafeInteger(id))) {
          byNumber.set(number, Number.isSafeInteger(id) ? id : undefined);
        }
      };

      document
        .querySelectorAll<HTMLElement>('li.section, [data-for="section"], #course-index [data-number]')
        .forEach((node) => {
          const linkedNumber = node.querySelector<HTMLAnchorElement>('a[href*="section="]')?.href;
          let number = node.getAttribute("data-number") ?? node.id.match(/^section-(\d+)$/)?.[1];
          if (!number && linkedNumber) {
            try {
              number = new URL(linkedNumber, document.baseURI).searchParams.get("section") ?? undefined;
            } catch {
              // The separate link scan below will ignore this malformed URL too.
            }
          }
          add(
            number,
            node.getAttribute("data-id") ?? node.getAttribute("data-sectionid"),
          );
        });
      document.querySelectorAll<HTMLAnchorElement>('a[href*="section="]').forEach((anchor) => {
        try {
          const url = new URL(anchor.href, document.baseURI);
          const parent = anchor.closest<HTMLElement>("[data-sectionid], [data-id]");
          add(
            url.searchParams.get("section"),
            parent?.getAttribute("data-sectionid") ?? parent?.getAttribute("data-id"),
          );
        } catch {
          // Ignore malformed provider links.
        }
      });
      return [...byNumber].map(([number, id]) => ({ number, id }));
    });
    const knownSections = new Map<number, number | undefined>();
    for (const entry of discovered) {
      if (Number.isSafeInteger(entry.number) && entry.number >= 0) knownSections.set(entry.number, entry.id);
    }
    let highestKnown = Math.max(0, ...knownSections.keys());
    const incompleteSections = new Set<number>();
    let consecutiveMisses = 0;

    for (let number = 0; number < MAX_SECTIONS_PER_COURSE; number += 1) {
      const url = new URL("/course/view.php", `${this.config.siteUrl}/`);
      url.searchParams.set("id", String(courseId));
      url.searchParams.set("section", String(number));
      const readSection = () => page.evaluate((wanted) => {
        const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-for="section"], li.section'));
        const sectionNumber = (candidate: HTMLElement) => {
          const explicit = candidate.getAttribute("data-number") ?? candidate.id.match(/^section-(\d+)$/)?.[1];
          if (explicit && /^\d+$/.test(explicit)) return Number(explicit);
          const href = candidate.querySelector<HTMLAnchorElement>('a[href*="section="]')?.href;
          if (!href) return undefined;
          try {
            const linked = new URL(href, document.baseURI).searchParams.get("section");
            return linked && /^\d+$/.test(linked) ? Number(linked) : undefined;
          } catch {
            return undefined;
          }
        };
        const node = nodes.find((candidate) => sectionNumber(candidate) === wanted);
        if (!node) return null;
        const clean = (element: Element | null) => {
          if (!element) return "";
          const copy = element.cloneNode(true) as Element;
          copy.querySelectorAll("script, style, .accesshide, .sr-only, .visually-hidden").forEach((hidden) => hidden.remove());
          return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
        };
        // Section pages title themselves "Section: <name> | <course> | UCL Moodle".
        const extrasOf = (globalThis as unknown as {
          __uclActivityExtras?: (item: Element) => { completion: unknown; dates: string[] };
        }).__uclActivityExtras;
        const fromDocument = document.title.match(/^Section:\s*(.+?)\s*\|/)?.[1]?.trim();
        const title = fromDocument || clean(node.querySelector('[data-for="section_title"], .sectionname'));
        const items = Array.from(node.querySelectorAll<HTMLElement>('[data-for="cmitem"], li.activity, .activity-item[data-id]')).map((item) => {
          const anchor = item.querySelector<HTMLAnchorElement>("a[href*='/mod/']");
          const hrefType = anchor?.href.match(/\/mod\/([^/]+)\//)?.[1] ?? "";
          const classType = Array.from(item.classList).find((name) => name.startsWith("modtype_"))?.slice("modtype_".length) ?? "";
          const knownClassType = ["resource", "page", "url", "book", "folder", "assign", "label", "lti"]
            .find((name) => item.classList.contains(name)) ?? "";
          const type = item.getAttribute("data-modtype")
            || item.getAttribute("data-activitytype")
            || classType
            || hrefType
            || knownClassType;
          const content = type === "label"
            ? item.querySelector(".activity-altcontent, .contentwithoutlink, .no-overflow")
            : null;
          const description = clean(content);
          const name = type === "label"
            ? description
            : clean(item.querySelector(".instancename, .activityname, [data-activityname]"));
          const links = Array.from((content ?? item).querySelectorAll<HTMLAnchorElement>("a[href]"))
            .map((link) => ({ name: clean(link) || link.getAttribute("title") || "Link", href: link.href }));
          let extras: { completion: unknown; dates: string[] } | null = null;
          try {
            extras = type === "label" || !extrasOf ? null : extrasOf(item);
          } catch {
            extras = null;
          }
          return {
            id: Number(item.getAttribute("data-id") ?? (item.id.match(/\d+$/)?.[0] ?? "")),
            type,
            name: name || item.getAttribute("data-activityname") || "",
            description,
            links,
            href: type === "label" ? "" : anchor?.href ?? "",
            extras,
          };
        }).filter((item, index, all) =>
          !Number.isSafeInteger(item.id) || all.findIndex((candidate) => candidate.id === item.id) === index,
        );
        return {
          id: Number(node.getAttribute("data-id") ?? node.getAttribute("data-sectionid") ?? ""),
          number: sectionNumber(node),
          title,
          items,
        };
      }, number);

      let parsed: Awaited<ReturnType<typeof readSection>> = null;
      let browserCheck = false;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await this.pacedGoto(page, url.toString(), {
          waitUntil: attempt === 0 ? "domcontentloaded" : "load",
          timeout: 60_000,
        });
        await waitForBrowserCheck(page);
        browserCheck = isBrowserCheckTitle(await page.title().catch(() => ""));
        if (!browserCheck) await installActivityExtras(page);
        parsed = browserCheck ? null : await readSection();
        if (parsed && parsed.number !== number) break;
        // An empty section page may still be rendering. It is accepted only as
        // explicitly incomplete after the second full-load attempt.
        if (parsed?.number === number && parsed.items.length > 0) break;
      }

      // Invalid section numbers commonly redirect to the course page or section
      // zero. A response is valid only when its explicit data-number matches the
      // requested number; neither a redirect nor a duplicate ends the scan.
      if (!parsed || parsed.number !== number) {
        consecutiveMisses += 1;
        if (knownSections.has(number) || browserCheck) incompleteSections.add(number);
        if (number >= highestKnown && consecutiveMisses >= CONSECUTIVE_SECTION_MISSES) break;
        continue;
      }

      consecutiveMisses = 0;
      highestKnown = Math.max(highestKnown, number);
      if (parsed.items.length === 0) incompleteSections.add(number);
      if (parsed.items.some((item) => item.type === "label" && !item.description && item.links.length === 0)) {
        incompleteSections.add(number);
      }
      const cmlist: number[] = [];
      for (const item of parsed.items) {
        if (!Number.isSafeInteger(item.id) || item.id <= 0) continue;
        cmlist.push(item.id);
        modules.push({
          id: item.id,
          name: boundedText(item.name, item.type === "label" ? MAX_LABEL_NAME_CHARS : MAX_LABEL_DESCRIPTION_CHARS),
          visible: true,
          uservisible: true,
          sectionid: Number.isSafeInteger(parsed.id) && parsed.id > 0 ? parsed.id : knownSections.get(number),
          sectionnumber: number,
          module: item.type,
          modname: item.type,
          url: safeSameSiteUrl(item.href, this.config.siteUrl),
          description: boundedText(item.description, MAX_LABEL_DESCRIPTION_CHARS),
          embeddedLinks: normalizeEmbeddedLinks(item.links, this.config.siteUrl),
          ...renderedModuleExtras(item.type, item.extras as RenderedActivityExtras | null),
        });
      }
      sections.push({
        id: Number.isSafeInteger(parsed.id) && parsed.id > 0 ? parsed.id : knownSections.get(number),
        section: number,
        number,
        title: parsed.title || (number === 0 ? "General" : ""),
        cmlist,
        visible: true,
      });
    }
    if (sections.length === 0) throw new Error("Could not read this Moodle course's pages.");
    finalizeRenderedCompletion(modules);
    const missingSections = [...incompleteSections].sort((a, b) => a - b);
    return {
      course: { id: courseId },
      section: sections,
      cm: modules,
      ...(missingSections.length > 0
        ? {
            incomplete: {
              missingSections,
              reason: "One or more Moodle section pages or rendered labels remained empty, redirected, or blocked after a full-load retry.",
            },
          }
        : {}),
    };
  }

  /** True when the open page is a signed-in Moodle page with a usable sesskey. */
  private async pageHasMoodleSession(page: Page): Promise<boolean> {
    if (page.isClosed()) return false;
    try {
      if (new URL(page.url()).hostname !== new URL(this.config.siteUrl).hostname) return false;
      return await page.evaluate(() => {
        const cfg = (window as unknown as { M?: { cfg?: { sesskey?: string | null } } }).M?.cfg;
        const signedOut = (document.body?.className ?? "").split(/\s+/).includes("notloggedin");
        return !signedOut && typeof cfg?.sesskey === "string" && cfg.sesskey.length > 0;
      });
    } catch {
      return false;
    }
  }

  /** List the files a folder activity page links to (same-host mod_folder pluginfile URLs only). */
  private async folderFileLinks(folderUrl: string): Promise<Array<{ name: string; path: string; url: string }>> {
    const { page } = await this.ensureAuthenticated();
    await this.pacedGoto(page, folderUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await waitForBrowserCheck(page);
    const expectedHost = new URL(this.config.siteUrl).hostname;
    const links = await page.locator("a[href*='/pluginfile.php/']").evaluateAll((anchors) =>
      anchors.map((anchor) => ({
        href: (anchor as HTMLAnchorElement).href,
        text: (anchor.textContent ?? "").replace(/\s+/g, " ").trim(),
      })),
    );
    return folderFilesFromLinks(links, expectedHost).slice(0, MAX_FILES_PER_FOLDER);
  }

  /**
   * Fetch one file listed inside a folder. The folder page is reopened first so
   * the file must still be linked from the user's current view of it.
   */
  private async fetchFolderFile(folderUrl: string, fileUrl: string): Promise<BrowserFetchedResponse> {
    const normalize = (value: string) => {
      const url = new URL(value);
      url.searchParams.delete("forcedownload");
      return url.toString();
    };
    const current = await this.folderFileLinks(folderUrl);
    if (!current.some((file) => normalize(file.url) === normalize(fileUrl))) {
      throw new Error("Selected folder file is no longer listed in that Moodle folder. Call moodle_resources again.");
    }

    const { page } = await this.ensureAuthenticated();
    const download = page.waitForEvent("download", { timeout: 60_000 }).catch(() => undefined);
    let response;
    try {
      response = await this.pacedGoto(page, fileUrl, { waitUntil: "commit", timeout: 60_000 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/download is starting/i.test(message)) throw error;
      const started = await download;
      if (!started) throw new Error("Moodle folder file started a download that could not be captured.");
      return downloadedFileResponse(started);
    }
    if (!response || response.status() < 200 || response.status() >= 300) {
      throw new Error(`Moodle folder file download failed${response ? ` with HTTP ${response.status()}` : ""}.`);
    }
    const mimeType = normalizeMime(response.headers()["content-type"] ?? "");
    if (classifyBrowserResourceResponse(response.url(), mimeType, this.config.siteUrl) !== "file") {
      throw new Error("Moodle folder file did not resolve to a document.");
    }
    return this.fetchFinalFileResponse(response.url(), response.request().headers());
  }

  /** Read one explicitly selected Moodle Page as bounded text without following its embedded links. */
  private async resolvePageResponse(moduleUrl: string, moduleName: string): Promise<BrowserFetchedResponse> {
    const { page } = await this.ensureAuthenticated();
    const expected = new URL(this.config.siteUrl);
    const source = new URL(moduleUrl);
    if (
      source.protocol !== "https:"
      || source.hostname !== expected.hostname
      || !/^\/mod\/page\/view\.php$/i.test(source.pathname)
    ) {
      throw new Error("Moodle returned an unsafe Page activity URL.");
    }

    const response = await this.pacedGoto(page, source.toString(), {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await waitForBrowserCheck(page);
    if (!response || response.status() < 200 || response.status() >= 300) {
      throw new Error(`Moodle Page navigation failed${response ? ` with HTTP ${response.status()}` : ""}.`);
    }
    const finalUrl = new URL(response.url());
    if (
      finalUrl.protocol !== "https:"
      || finalUrl.hostname !== expected.hostname
      || !/^\/mod\/page\/view\.php$/i.test(finalUrl.pathname)
      || isBrowserCheckTitle(await page.title().catch(() => ""))
    ) {
      throw new Error("Moodle Page navigation reached an unexpected page.");
    }

    const rendered = await page.evaluate(() => {
      const root = document.querySelector(
        "#region-main .box.generalbox, [role='main'] .box.generalbox, [role='main'] .activity-description, main",
      );
      if (!root) return { title: document.title, text: "" };
      const copy = root.cloneNode(true) as Element;
      copy.querySelectorAll("script, style, nav, .accesshide, .sr-only, .visually-hidden").forEach((node) => node.remove());
      return {
        title: document.querySelector("h1")?.textContent?.replace(/\s+/g, " ").trim() || document.title,
        text: (copy.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    });
    if (!rendered.text) throw new Error("Selected Moodle Page contained no readable text.");
    const text = boundedText(rendered.text, MAX_PAGE_TEXT_CHARS);
    const filename = `${safeFilename(rendered.title || moduleName || "Moodle page")}.txt`;
    const bytes = Buffer.from(text, "utf8");
    return {
      status: response.status(),
      url: response.url(),
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "content-length": String(bytes.byteLength),
      },
      bytes,
    };
  }

  private async resolveResourceResponse(moduleUrl: string): Promise<BrowserFetchedResponse> {
    const { page } = await this.ensureAuthenticated();
    const expected = new URL(this.config.siteUrl);
    const source = new URL(moduleUrl);
    if (source.protocol !== "https:" || source.hostname !== expected.hostname) {
      throw new Error("Moodle returned a resource URL outside the configured HTTPS Moodle host.");
    }

    // Resources set to "force download" never render: Chromium turns the
    // navigation into a download and page.goto rejects. Capture that download.
    const download = page.waitForEvent("download", { timeout: 60_000 }).catch(() => undefined);
    let initial;
    try {
      initial = await this.pacedGoto(page, source.toString(), {
        waitUntil: "commit",
        timeout: 60_000,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/download is starting/i.test(message)) throw error;
      const started = await download;
      if (!started) throw new Error("Moodle resource started a download that could not be captured.");
      return downloadedFileResponse(started);
    }
    if (!initial) throw new Error("Moodle resource navigation returned no response.");
    if (initial.status() < 200 || initial.status() >= 300) {
      throw new Error(`Moodle resource navigation failed with HTTP ${initial.status()}.`);
    }

    const initialMime = normalizeMime(initial.headers()["content-type"] ?? "");
    const classification = classifyBrowserResourceResponse(initial.url(), initialMime, this.config.siteUrl);
    if (classification === "file") {
      return this.fetchFinalFileResponse(initial.url(), initial.request().headers());
    }
    if (classification === "reject") {
      throw new Error("Moodle resource navigation reached an unsafe or unexpected response.");
    }

    const finalUrl = new URL(initial.url());
    // Embedded-display resources put the document in an <object>/<iframe>
    // further down the page; at "commit" only the header (with the user's
    // avatar) may have arrived. Read the HTML once the document has parsed.
    await page.waitForLoadState("domcontentloaded", { timeout: 30_000 }).catch(() => undefined);
    await waitForBrowserCheck(page);
    const html = await page.content();
    for (const candidate of pluginfileCandidates(html, finalUrl)) {
      try {
        return await this.fetchFileResponse(candidate);
      } catch {
        // Try the next same-host pluginfile candidate.
      }
    }

    throw new Error("Selected Moodle resource resolved to an HTML page but no accessible pluginfile link was found.");
  }

  private async fetchFileResponse(fileUrl: string): Promise<BrowserFetchedResponse> {
    const { page } = await this.ensureOpen();
    const source = new URL(fileUrl);
    const expected = new URL(this.config.siteUrl);
    if (source.protocol !== "https:" || source.hostname !== expected.hostname) {
      throw new Error("Moodle returned a file URL outside the configured HTTPS Moodle host.");
    }

    source.searchParams.delete("token");
    const candidates = [source.toString()];
    if (source.pathname === "/webservice/pluginfile.php") {
      const browserUrl = new URL(source.toString());
      browserUrl.pathname = "/pluginfile.php";
      candidates.unshift(browserUrl.toString());
    }

    let lastStatus: number | undefined;
    for (const candidate of candidates) {
      const download = page.waitForEvent("download", { timeout: 60_000 }).catch(() => undefined);
      let response;
      try {
        response = await this.pacedGoto(page, candidate, {
          waitUntil: "commit",
          timeout: 60_000,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/download is starting/i.test(message)) throw error;
        const started = await download;
        if (!started) throw new Error("Moodle file started a download that could not be captured.");
        return downloadedFileResponse(started);
      }
      if (!response) continue;
      lastStatus = response.status();
      if (response.status() < 200 || response.status() >= 300) continue;

      const mimeType = normalizeMime(response.headers()["content-type"] ?? "");
      if (classifyBrowserResourceResponse(response.url(), mimeType, this.config.siteUrl) === "file") {
        return this.fetchFinalFileResponse(response.url(), response.request().headers());
      }
    }

    throw new Error(
      `Moodle file download failed${lastStatus ? ` with HTTP ${lastStatus}` : ""}. The session may have expired or the resource may no longer be available.`,
    );
  }

  private async fetchFinalFileResponse(
    finalUrl: string,
    browserRequestHeaders: Record<string, string>,
  ): Promise<BrowserFetchedResponse> {
    const { context } = await this.ensureOpen();
    const source = new URL(finalUrl);
    if (source.protocol !== "https:") {
      throw new Error("Moodle resource navigation produced a non-HTTPS final file URL.");
    }

    const headers: Record<string, string> = {};
    for (const name of ["accept", "accept-language", "referer", "user-agent"] as const) {
      const value = browserRequestHeaders[name];
      if (value) headers[name] = value;
    }

    const response = await context.request.get(source.toString(), {
      failOnStatusCode: false,
      timeout: 60_000,
      maxRedirects: 5,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });

    const responseHeaders = response.headers();
    if (response.status() < 200 || response.status() >= 300) {
      throw new Error(`Moodle final file fetch failed with HTTP ${response.status()}.`);
    }

    const responseUrl = new URL(response.url());
    if (responseUrl.protocol !== "https:") {
      throw new Error("Moodle final file fetch left HTTPS.");
    }
    const mimeType = normalizeMime(responseHeaders["content-type"] ?? "");
    if (isHtmlMime(mimeType)) {
      throw new Error("Moodle final file fetch returned HTML instead of a document.");
    }

    const contentLength = Number(responseHeaders["content-length"] ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_RAW_DOWNLOAD_BYTES) {
      throw new Error(
        `Selected Moodle file exceeds the ${MAX_RAW_DOWNLOAD_BYTES / 1024 / 1024} MB raw download limit.`,
      );
    }

    const bytes = Buffer.from(await response.body());
    if (bytes.byteLength > MAX_RAW_DOWNLOAD_BYTES) {
      throw new Error(
        `Selected Moodle file exceeds the ${MAX_RAW_DOWNLOAD_BYTES / 1024 / 1024} MB raw download limit.`,
      );
    }

    return {
      status: response.status(),
      url: response.url(),
      headers: responseHeaders,
      bytes,
    };
  }

  private pruneFileRefs(): void {
    const now = Date.now();
    for (const [id, ref] of this.fileRefs) {
      if (ref.expiresAt <= now) this.fileRefs.delete(id);
    }
  }
}

const COMPLETION_NOTE =
  "completion is the student's own Moodle activity completion: \"not-tracked\" means the teacher did not enable tracking (not that it is undone), \"unknown\" means Moodle did not say. For external tools (lti), complete may only mean the link was opened. dates are Moodle's own Opens/Due/Closes lines, shown when the rendered course page was read.";

const UNKNOWN_COMPLETION: ActivityCompletion = { tracked: null, state: "unknown", source: "none" };

async function installActivityExtras(page: Page): Promise<void> {
  try {
    await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
    await page.evaluate(ACTIVITY_EXTRAS_SHIM);
  } catch {
    // Dates/completion are optional enrichment; structure reads still work without them.
  }
}

function renderedModuleExtras(
  type: string,
  extras: RenderedActivityExtras | null | undefined,
): Pick<CourseStateModule, "completion" | "dates"> {
  if (type === "label") return {};
  return {
    completion: completionFromRendered(extras?.completion) ?? UNKNOWN_COMPLETION,
    ...(extras?.dates && extras.dates.length > 0 ? { dates: extras.dates } : {}),
  };
}

/**
 * When a rendered page showed completion for some activities, the others in the
 * same course have no tracking. If none showed any, leave them "unknown".
 */
export function finalizeRenderedCompletion(modules: CourseStateModule[]): void {
  const anyRendered = modules.some((module) => module.completion?.source === "rendered-page");
  if (!anyRendered) return;
  for (const module of modules) {
    if ((module.module ?? module.modname) === "label") continue;
    if (!module.completion || module.completion.source === "none") {
      module.completion = { tracked: false, state: "not-tracked", source: "rendered-page" };
    }
  }
}

/** Add rendered dates to every activity, and rendered completion where the course state had none. */
function applyRenderedExtras(modules: CourseStateModule[], details: Map<number, RenderedModuleDetail>): void {
  for (const module of modules) {
    if (module.id === undefined || (module.module ?? module.modname) === "label") continue;
    const extras = details.get(module.id)?.extras;
    if (!extras) continue;
    if (extras.dates.length > 0) module.dates = extras.dates;
    if (!module.completion || module.completion.state === "unknown") {
      const rendered = completionFromRendered(extras.completion);
      if (rendered) module.completion = rendered;
    }
  }
}

function outlineCompletion(completion: ActivityCompletion) {
  return {
    state: completion.state,
    ...(completion.conditions && completion.conditions.length > 0 ? { conditions: completion.conditions } : {}),
  };
}

function markCourseStateIncomplete(state: CourseState, sections: number[], reason: string): CourseState {
  const missingSections = new Set(state.incomplete?.missingSections ?? []);
  for (const section of sections) {
    if (Number.isSafeInteger(section) && section >= 0) missingSections.add(section);
  }
  state.incomplete = {
    missingSections: [...missingSections].sort((a, b) => a - b),
    reason: state.incomplete ? `${state.incomplete.reason} ${reason}` : reason,
  };
  return state;
}

function normalizeEmbeddedLinks(
  links: Array<{ name: string; href: string }>,
  siteUrl: string,
): EmbeddedModuleLink[] {
  const site = new URL(siteUrl);
  const seen = new Set<string>();
  const normalized: EmbeddedModuleLink[] = [];
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.href, `${siteUrl}/`);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    url.hash = "";
    const name = boundedText(link.name || "Link", 500);

    let entry: EmbeddedModuleLink | undefined;
    if (url.hostname === site.hostname && /\/(?:webservice\/)?pluginfile\.php\//i.test(url.pathname)) {
      url.searchParams.delete("token");
      entry = { name, url: url.toString(), kind: "file" };
    } else if (url.hostname === site.hostname) {
      const activity = url.pathname.match(/^\/mod\/([^/]+)\/view\.php$/i)?.[1];
      const id = url.searchParams.get("id");
      if (activity && id && /^\d+$/.test(id)) {
        const safe = new URL(url.pathname, `${siteUrl}/`);
        safe.searchParams.set("id", id);
        entry = { name, url: safe.toString(), kind: "activity", activityType: activity.toLowerCase() };
      } else if (!hasCredentialQuery(url)) {
        entry = { name, url: url.toString(), kind: "external" };
      }
    } else if (!hasCredentialQuery(url)) {
      entry = { name, url: url.toString(), kind: "external" };
    }

    if (!entry || seen.has(entry.url)) continue;
    seen.add(entry.url);
    normalized.push(entry);
  }
  return normalized;
}

function hasCredentialQuery(url: URL): boolean {
  return [...url.searchParams.keys()].some((key) =>
    /(?:token|sesskey|(?:^|_)key$|signature|(?:^|_)sig$|auth|x-amz-|expires|policy)/i.test(key),
  );
}

function stablePluginfilePath(value: string): string {
  try {
    const url = new URL(value);
    const marker = url.pathname.match(/\/(?:webservice\/)?pluginfile\.php\/(.+)$/i)?.[1];
    if (!marker) return url.pathname;
    try {
      return decodeURIComponent(marker);
    } catch {
      return marker;
    }
  } catch {
    return "file";
  }
}

function boundedText(value: string, maxChars: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function safeFilename(value: string): string {
  const safe = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  return (safe || "Moodle page").slice(0, 150);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

function nullableStringField(value: Record<string, unknown>, key: string): string | null | undefined {
  const field = value[key];
  if (field === null) return null;
  return typeof field === "string" ? field : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;

  const trimmed = value.trim();
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function numberField(value: Record<string, unknown>, key: string): number | undefined {
  return finiteNumber(value[key]);
}

function numberArrayField(value: Record<string, unknown>, key: string): number[] {
  const field = value[key];
  if (!Array.isArray(field)) return [];

  const numbers: number[] = [];
  for (const item of field) {
    const parsed = finiteNumber(item);
    if (parsed !== undefined) numbers.push(parsed);
  }
  return numbers;
}

function booleanField(value: Record<string, unknown>, key: string): boolean | undefined {
  const field = value[key];
  return typeof field === "boolean" ? field : undefined;
}

function booleanish(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 0) return false;
  if (value === 1) return true;
  return undefined;
}

function safeSameSiteUrl(value: string | undefined, siteUrl: string): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value, `${siteUrl}/`);
    const expected = new URL(siteUrl);
    if (parsed.protocol !== "https:" || parsed.hostname !== expected.hostname) return undefined;
    parsed.searchParams.delete("token");
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function classifyBrowserResourceResponse(
  responseUrl: string,
  mimeType: string,
  siteUrl: string,
): BrowserResourceResponseKind {
  try {
    const response = new URL(responseUrl);
    const expected = new URL(siteUrl);
    if (response.protocol !== "https:") return "reject";
    if (response.hostname === expected.hostname && response.pathname.startsWith("/login/")) return "reject";

    if (isHtmlMime(normalizeMime(mimeType))) {
      return response.hostname === expected.hostname ? "moodle-html" : "reject";
    }

    return "file";
  } catch {
    return "reject";
  }
}

const DOWNLOAD_MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  odt: "application/vnd.oasis.opendocument.text",
  odp: "application/vnd.oasis.opendocument.presentation",
  txt: "text/plain",
  csv: "text/csv",
  zip: "application/zip",
};

export function mimeForDownloadName(filename: string): string {
  const extension = filename.toLowerCase().split(".").pop() ?? "";
  return DOWNLOAD_MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

async function downloadedFileResponse(download: import("playwright-core").Download): Promise<BrowserFetchedResponse> {
  const filePath = await download.path();
  try {
    const size = fs.statSync(filePath).size;
    if (size > MAX_RAW_DOWNLOAD_BYTES) {
      throw new Error(`Selected Moodle file exceeds the ${MAX_RAW_DOWNLOAD_BYTES / 1024 / 1024} MB raw download limit.`);
    }
    const filename = download.suggestedFilename();
    const bytes = fs.readFileSync(filePath);
    return {
      status: 200,
      url: download.url(),
      headers: {
        "content-type": mimeForDownloadName(filename),
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "content-length": String(bytes.byteLength),
      },
      bytes,
    };
  } finally {
    // Do not leave a copy of the user's course file in Playwright's temp area.
    await download.delete().catch(() => undefined);
  }
}

async function waitForPanoptoListFrame(
  page: Page,
  timeoutMs: number,
): Promise<{ frame: import("playwright-core").Frame; info: NonNullable<ReturnType<typeof panoptoListFrameInfo>> } | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // page.frames() includes descendants, not just top-level iframes, which is
    // important because the Moodle LTI launch may nest Panopto's List.aspx.
    for (const frame of page.frames()) {
      const info = panoptoListFrameInfo(frame.url());
      if (!info) continue;
      await frame.waitForLoadState("domcontentloaded", {
        timeout: Math.max(1, deadline - Date.now()),
      }).catch(() => undefined);
      const loadedInfo = panoptoListFrameInfo(frame.url());
      if (loadedInfo) return { frame, info: loadedInfo };
    }
    await page.waitForTimeout(500);
  }
  return undefined;
}

export function isDataEndpointBlocked(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /MOODLE_AJAX_NOT_JSON/.test(message);
}

/** Enrolled courses from profile-page links (".../user/view.php?id=U&course=C" or "/course/view.php?id=C"). */
export function coursesFromProfileLinks(links: Array<{ href: string; text: string }>, siteUrl: string) {
  const host = new URL(siteUrl).hostname;
  const seen = new Set<number>();
  const courses: Array<{ id: number; fullname: string; shortname: string; viewUrl: string }> = [];
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.href);
    } catch {
      continue;
    }
    if (url.hostname !== host || !/\/user\/view\.php$/.test(url.pathname)) continue;
    const id = Number(url.searchParams.get("course"));
    if (!Number.isSafeInteger(id) || id <= 1 || seen.has(id) || !link.text) continue;
    seen.add(id);
    courses.push({
      id,
      fullname: link.text,
      shortname: link.text.split(/[: ]/)[0] ?? link.text,
      viewUrl: new URL(`/course/view.php?id=${id}`, `${siteUrl}/`).toString(),
    });
  }
  return courses;
}

/** True for Cloudflare's interstitial browser-check page ("Just a moment..."). */
export function isBrowserCheckTitle(title: string): boolean {
  return /^just a moment|^attention required|checking your browser/i.test(title.trim());
}

/**
 * UCL Moodle is behind Cloudflare. After bursts of navigation it can show a
 * browser-check interstitial, which a real browser clears by itself within a
 * few seconds. Wait for that to happen rather than misreading the interstitial
 * as a signed-out page. Nothing is solved or bypassed here: if the check does
 * not clear on its own, the normal authentication checks then fail.
 */
async function waitForBrowserCheck(page: Page, timeoutMs = 25_000): Promise<void> {
  let title = "";
  try {
    title = await page.title();
  } catch {
    return;
  }
  if (!isBrowserCheckTitle(title)) return;
  await page
    .waitForFunction(
      () => !/^just a moment|^attention required|checking your browser/i.test(document.title.trim()),
      undefined,
      { timeout: timeoutMs, polling: 500 },
    )
    .catch(() => undefined);
  await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => undefined);
}

export function folderFilesFromLinks(
  links: Array<{ href: string; text: string }>,
  expectedHost: string,
): Array<{ name: string; path: string; url: string }> {
  const seen = new Set<string>();
  const files: Array<{ name: string; path: string; url: string }> = [];
  const marker = "/mod_folder/content/";
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.href);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.hostname !== expectedHost) continue;
    const index = url.pathname.indexOf(marker);
    if (!url.pathname.includes("/pluginfile.php/") || index < 0) continue;
    url.searchParams.delete("token");
    // Path after the revision segment: /mod_folder/content/<rev>/<sub/dirs/file>
    const encodedPath = url.pathname.slice(index + marker.length).split("/").slice(1).join("/");
    let path = encodedPath;
    try {
      path = decodeURIComponent(encodedPath);
    } catch {
      // keep the encoded form
    }
    if (!path || seen.has(path)) continue;
    seen.add(path);
    files.push({ name: link.text || path.split("/").pop() || path, path, url: url.toString() });
  }
  return files;
}

export function pluginfileCandidates(html: string, baseUrl: URL): string[] {
  const matches = new Set<string>();
  const pattern = /(?:href|src|data)\s*=\s*["']([^"']*(?:\/webservice\/pluginfile\.php|\/pluginfile\.php)[^"']*)["']/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = match[1];
    if (!raw) continue;
    try {
      const decoded = raw.replace(/&amp;/g, "&");
      const parsed = new URL(decoded, baseUrl);
      if (parsed.protocol === "https:" && parsed.hostname === baseUrl.hostname) {
        matches.add(parsed.toString());
      }
    } catch {
      // Ignore malformed candidate URLs.
    }
  }
  // A resource page also embeds theme/course images served from pluginfile.php.
  // Try the resource's own file area first and images last, so a logo or course
  // image is never mistaken for the selected document.
  const rank = (candidate: string): number => {
    const pathname = new URL(candidate).pathname;
    if (pathname.includes("/mod_resource/content/")) return 0;
    if (/\.(png|jpe?g|gif|svg|webp|ico)$/i.test(pathname)) return 2;
    return 1;
  };
  return [...matches].sort((a, b) => rank(a) - rank(b));
}

function filenameFromResponse(response: BrowserFetchedResponse, fallback: string): string {
  const disposition = response.headers["content-disposition"] ?? "";
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf8) {
    try {
      return decodeURIComponent(utf8.replace(/^"|"$/g, ""));
    } catch {
      return utf8.replace(/^"|"$/g, "");
    }
  }

  const plain =
    disposition.match(/filename\s*=\s*"([^"]+)"/i)?.[1] ?? disposition.match(/filename\s*=\s*([^;]+)/i)?.[1]?.trim();
  if (plain) return plain.replace(/^"|"$/g, "");

  try {
    const url = new URL(response.url);
    const name = url.pathname.split("/").filter(Boolean).pop();
    if (name) return decodeURIComponent(name);
  } catch {
    // Fall through to the activity name.
  }

  return fallback || "document";
}

function normalizeMime(value: string): string {
  return value.split(";", 1)[0]!.trim().toLowerCase();
}

function isTextMime(value: string): boolean {
  return (
    value.startsWith("text/") ||
    value === "application/json" ||
    value.endsWith("+json") ||
    value === "application/xml" ||
    value.endsWith("+xml")
  );
}

function isHtmlMime(value: string): boolean {
  return value === "text/html" || value === "application/xhtml+xml";
}

export function browserProfileDisplayPath(profileDirectory: string): string {
  return path.relative(process.cwd(), profileDirectory) || ".";
}
