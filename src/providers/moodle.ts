import { createHash } from "node:crypto";

import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { DocumentCache } from "../cache/document-cache.js";
import type { MoodleConfig } from "../config.js";
import { extractDownloadedToolResult } from "../documents/extract.js";
import { ChildMcpClient, childFailure } from "../mcp/child.js";
import { BrowserMoodleClient } from "../moodle/browser-client.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const CACHE_WRITING_READ = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

interface MoodleCacheRef {
  courseId: number;
  moduleId: number;
  moduleName: string;
  sourceKey: string;
  sectionId?: number;
  sectionNumber?: number;
  sectionName?: string;
}

export class MoodleProvider {
  private readonly child?: ChildMcpClient;
  private readonly browser: BrowserMoodleClient;
  private readonly cacheRefs = new Map<string, MoodleCacheRef>();

  constructor(
    private readonly config: MoodleConfig,
    private readonly documentCache?: DocumentCache,
  ) {
    if (config.token) {
      this.child = new ChildMcpClient({
        name: "moodle",
        command: process.execPath,
        args: [config.entrypoint],
        env: {
          MOODLE_URL: config.siteUrl,
          MOODLE_TOKEN: config.token,
        },
      });
    }

    this.browser = new BrowserMoodleClient({
      siteUrl: config.siteUrl,
      profileDirectory: config.browserProfile,
      channel: config.browserChannel,
      headless: config.browserHeadless,
      idleTimeoutMs: config.browserIdleTimeoutMs,
    });
  }

  get configured(): boolean {
    return Boolean(this.child) || this.browser.profileExists;
  }

  get authMode(): "web-service-token" | "browser-session" | "not-configured" {
    if (this.child) return "web-service-token";
    if (this.browser.profileExists) return "browser-session";
    return "not-configured";
  }

  register(server: McpServer): void {
    server.registerTool(
      "moodle_status",
      {
        title: "UCL Moodle status",
        description: "Check the active read-only Moodle transport and authenticated site status.",
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      async () => {
        if (this.child) return this.forwardChild("moodle_get_site_info");
        if (!this.browser.profileExists) return this.notConfigured();
        return this.runBrowser("Moodle status", async () => {
          const courses = await this.browser.courses();
          return {
            transport: "browser-session",
            site: this.config.siteUrl,
            authenticated: true,
            siteName: "UCL Moodle",
            detectedCourseCount: courses.length,
          };
        });
      },
    );

    server.registerTool(
      "moodle_courses",
      {
        title: "List UCL Moodle courses",
        description: "List the authenticated student's enrolled Moodle courses.",
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      async () => {
        if (this.child) return this.forwardChild("moodle_list_courses");
        return this.runBrowser("Moodle courses", () => this.browser.courses());
      },
    );

    server.registerTool(
      "moodle_course_outline",
      {
        title: "Read Moodle course outline",
        description: "Read sections and activities for one enrolled Moodle course.",
        inputSchema: z.object({ courseId: z.number().int().positive() }),
        annotations: READ_ONLY,
      },
      async ({ courseId }) => {
        if (this.child) return this.forwardChild("moodle_get_course", { courseId });
        return this.runBrowser("Moodle course outline", () => this.browser.outline(courseId));
      },
    );

    server.registerTool(
      "moodle_course_grades",
      {
        title: "Read my Moodle grades for a course",
        description: MOODLE_COURSE_GRADES_DESCRIPTION,
        inputSchema: z.object({ courseId: z.number().int().positive() }),
        annotations: READ_ONLY,
      },
      async ({ courseId }) => {
        if (this.child) return gradesUnsupportedOnTokenTransport("moodle_course_grades");
        return this.runBrowser("Moodle course grades", () => this.browser.courseGrades(courseId));
      },
    );

    server.registerTool(
      "moodle_quiz_results",
      {
        title: "Read my Moodle quiz results",
        description: MOODLE_QUIZ_RESULTS_DESCRIPTION,
        inputSchema: z.object({
          courseId: z.number().int().positive(),
          quizIds: z.array(z.number().int().positive()).min(1).max(10).optional(),
        }),
        annotations: READ_ONLY,
      },
      async ({ courseId, quizIds }) => {
        if (this.child) return gradesUnsupportedOnTokenTransport("moodle_quiz_results");
        return this.runBrowser("Moodle quiz results", () => this.browser.quizResults(courseId, quizIds));
      },
    );

    server.registerTool(
      "moodle_resources",
      {
        title: "List Moodle resources",
        description:
          "List files and activity links for a course, grouped by section. Downloadable files are represented by opaque, short-lived file IDs rather than authenticated Moodle URLs.",
        inputSchema: z.object({ courseId: z.number().int().positive() }),
        annotations: READ_ONLY,
      },
      async ({ courseId }) => {
        if (this.child) return this.forwardChild("moodle_list_resources", { courseId });
        return this.runBrowser("Moodle resources", async () => {
          const value = await this.browser.resources(courseId);
          this.rememberCacheRefs(courseId, value);
          return value;
        });
      },
    );

    server.registerTool(
      "moodle_recordings",
      {
        title: "List Moodle lecture recordings",
        description:
          "List the Panopto lecture recordings for one enrolled course (title, date, duration). Use moodle_recording_transcript to read what was said in one.",
        inputSchema: z.object({ courseId: z.number().int().positive() }),
        annotations: READ_ONLY,
      },
      async ({ courseId }) => {
        if (this.child) return this.notConfigured();
        return this.runBrowser("Moodle recordings", () => this.browser.recordings(courseId));
      },
    );

    server.registerTool(
      "moodle_recording_transcript",
      {
        title: "Read a lecture recording transcript",
        description:
          "Read the timestamped captions (automatic transcript) of one Panopto lecture recording returned by moodle_recordings. Successful reads are stored in the disposable local document cache so document_search can find them later.",
        inputSchema: z.object({
          courseId: z.number().int().positive(),
          recordingId: z.string().min(36).max(36),
          maxChars: z.number().int().min(1_000).max(400_000).default(150_000),
        }),
        annotations: CACHE_WRITING_READ,
      },
      async ({ courseId, recordingId, maxChars }) => {
        if (this.child) return this.notConfigured();
        return this.runBrowser("Moodle recording transcript", async () => {
          const value = await this.browser.recordingTranscript(courseId, recordingId, maxChars);
          if (this.documentCache && typeof value.transcript === "string" && value.transcript) {
            try {
              await this.documentCache.put({
                provenance: {
                  provider: "moodle",
                  sourceKey: `moodle:course:${courseId}:recording:${value.recording.recordingId}`,
                  title: `Transcript: ${value.recording.title}`,
                  mimeType: "text/plain",
                  courseId,
                },
                format: "text",
                text: value.transcript,
                truncated: value.truncated,
                contentHash: createHash("sha256").update(value.transcript).digest("hex"),
              });
            } catch {
              // The cache is disposable; a failed write must not fail the read.
            }
          }
          return value;
        });
      },
    );

    server.registerTool(
      "moodle_fetch_resource",
      {
        title: "Fetch selected Moodle resource",
        description:
          "Fetch one explicitly selected Moodle file or rendered Page using the opaque fileId returned by moodle_resources. The browser-session transport re-checks that the source is still visible before reading it.",
        inputSchema: z.object({ fileId: z.string().min(1) }),
        annotations: READ_ONLY,
      },
      async ({ fileId }) => {
        if (this.child) return this.forwardChild("moodle_download_file", { fileId });
        if (!this.browser.profileExists) return this.notConfigured();
        try {
          return (await this.browser.fetchResource(fileId)) as any;
        } catch (error) {
          return childFailure("Moodle browser-session", error);
        }
      },
    );

    server.registerTool(
      "moodle_read_resource",
      {
        title: "Read selected Moodle document",
        description:
          "Fetch one explicitly selected Moodle file or Page and extract model-friendly text/Markdown. Successful browser-session reads are stored in the disposable local document cache for later lexical search; no bulk course ingestion occurs.",
        inputSchema: z.object({
          fileId: z.string().min(1),
          format: z.enum(["markdown", "text"]).default("markdown"),
        }),
        annotations: CACHE_WRITING_READ,
      },
      async ({ fileId, format }) => {
        if (!this.configured) return this.notConfigured();

        try {
          const cacheRef = this.child ? undefined : this.cacheRefs.get(fileId);
          const downloaded = this.child
            ? await this.child.callTool("moodle_download_file", { fileId })
            : await this.browser.fetchResource(fileId);
          const document = await extractDownloadedToolResult(downloaded, format);

          let cacheState: "updated" | "unchanged" | "failed" | undefined;
          if (cacheRef && this.documentCache) {
            try {
              const cached = await this.documentCache.put({
                provenance: {
                  provider: "moodle",
                  sourceKey: cacheRef.sourceKey,
                  title: document.filename,
                  mimeType: document.mimeType,
                  courseId: cacheRef.courseId,
                  moduleId: cacheRef.moduleId,
                  moduleName: cacheRef.moduleName,
                  ...(cacheRef.sectionId !== undefined ? { sectionId: cacheRef.sectionId } : {}),
                  ...(cacheRef.sectionNumber !== undefined ? { sectionNumber: cacheRef.sectionNumber } : {}),
                  ...(cacheRef.sectionName ? { sectionName: cacheRef.sectionName } : {}),
                },
                format: document.format,
                text: document.text,
                truncated: document.truncated,
                contentHash: document.contentHash,
              });
              cacheState = cached.changed ? "updated" : "unchanged";
            } catch {
              cacheState = "failed";
            }
          }

          const metadata = [
            `# ${document.filename}`,
            `- MIME: ${document.mimeType}`,
            `- Extraction format: ${document.format}`,
            `- Truncated: ${document.truncated ? "yes" : "no"}`,
            ...(cacheState === "updated" ? ["- Local cache: updated"] : []),
            ...(cacheState === "unchanged" ? ["- Local cache: unchanged"] : []),
            ...(cacheState === "failed" ? ["- Local cache: unavailable; document read still succeeded"] : []),
            ...(document.warnings.length > 0 ? [`- Parser warnings: ${document.warnings.join(" | ")}`] : []),
          ].join("\n");

          return {
            content: [
              {
                type: "text" as const,
                text: `${metadata}\n\n${document.text}`,
              },
            ],
          };
        } catch (error) {
          return childFailure("Moodle document extraction", error);
        }
      },
    );
  }

  async close(): Promise<void> {
    await Promise.all([this.child?.close(), this.browser.close()]);
  }

  private rememberCacheRefs(courseId: number, value: unknown): void {
    for (const [fileId, ref] of this.cacheRefs) {
      if (ref.courseId === courseId) this.cacheRefs.delete(fileId);
    }

    if (!isRecord(value) || !Array.isArray(value.sections)) return;
    for (const section of value.sections) {
      if (!isRecord(section) || !Array.isArray(section.resources)) continue;
      const sectionId = numberValue(section.id);
      const sectionNumber = numberValue(section.number);
      const sectionName = typeof section.name === "string" ? section.name : undefined;

      for (const resource of section.resources) {
        if (!isRecord(resource)) continue;
        const fileId = typeof resource.fileId === "string" ? resource.fileId : undefined;
        const moduleId = numberValue(resource.moduleId);
        if (!fileId || moduleId === undefined) continue;
        const moduleName =
          typeof resource.moduleName === "string" && resource.moduleName ? resource.moduleName : "Moodle resource";

        const folderFilePath = typeof resource.folderFilePath === "string" ? resource.folderFilePath : undefined;
        const embeddedFilePath = typeof resource.embeddedFilePath === "string" ? resource.embeddedFilePath : undefined;
        this.cacheRefs.set(fileId, {
          courseId,
          moduleId,
          moduleName,
          // Files in one folder share a module ID; the in-folder path keeps them distinct.
          sourceKey: folderFilePath || embeddedFilePath
            ? `moodle:course:${courseId}:module:${moduleId}:file:${folderFilePath ?? embeddedFilePath}`
            : `moodle:course:${courseId}:module:${moduleId}`,
          ...(sectionId !== undefined ? { sectionId } : {}),
          ...(sectionNumber !== undefined ? { sectionNumber } : {}),
          ...(sectionName ? { sectionName } : {}),
        });
      }
    }
  }

  private notConfigured() {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: [
            "Moodle is not authenticated locally.",
            "Preferred UCL path: run `npm run auth:moodle-browser`, complete normal UCL/Microsoft SSO, then restart/retry the connector.",
            "Alternative: set UCL_MOODLE_TOKEN only if UCL later provides a genuine Moodle Web Services/mobile token.",
            "Do not use the RSS token shown on Moodle's token page.",
          ].join("\n"),
        },
      ],
    };
  }

  private async runBrowser(label: string, operation: () => Promise<unknown>) {
    if (!this.browser.profileExists) return this.notConfigured();
    try {
      const value = await operation();
      return textResult(value);
    } catch (error) {
      return childFailure(`${label} browser-session`, error);
    }
  }

  private async forwardChild(name: string, args: Record<string, unknown> = {}) {
    if (!this.child) return this.notConfigured();

    try {
      return (await this.child.callTool(name, args)) as any;
    } catch (error) {
      return childFailure("Moodle", error);
    }
  }
}

export const MOODLE_COURSE_GRADES_DESCRIPTION =
  "Read the signed-in student's own Moodle user grade report for one enrolled course (from moodle_courses): grade items with their categories, weights, grades, ranges, percentages, contribution to the course total, released feedback, and category/course totals. It also lists visible graded-type activities that have no row in the report (coverage.missingFromReport), because teachers often hide items from the gradebook; for quizzes, follow up with moodle_quiz_results. Call once per course to compare several modules. Read-only; nothing is stored.";

export const MOODLE_QUIZ_RESULTS_DESCRIPTION =
  "Read the signed-in student's own results from the quiz pages of one enrolled course: the quiz grade Moodle shows (e.g. \"Your final grade for this quiz is 13.50/15.00\"), grading method, each attempt's state, marks, grade and released feedback. Use it when moodle_course_grades lists quizzes as missing from the report. Pass quizIds (module IDs from moodle_course_outline or the grades coverage) to read specific quizzes; otherwise up to 10 visible quizzes are read. Never starts or reviews an attempt. \"not-released\" is not a zero. Read-only; nothing is stored.";

function gradesUnsupportedOnTokenTransport(tool: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: [
          `${tool} is not supported on the Moodle Web Services token transport.`,
          "Grades are read from Moodle's own pages through the dedicated browser session; unset UCL_MOODLE_TOKEN and use `npm run auth:moodle-browser` to enable it.",
        ].join("\n"),
      },
    ],
  };
}

function textResult(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2),
      },
    ],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
