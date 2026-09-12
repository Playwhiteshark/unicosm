import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  chromium,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core";

import { browserStorageStatePath } from "./browser-state.js";

export interface BrowserMoodleConfig {
  siteUrl: string;
  profileDirectory: string;
  channel: string;
  headless: boolean;
}

interface FileRef {
  courseId: number;
  moduleId: number;
  filename: string;
  filepath: string;
  mimeType: string;
  size?: number;
  modifiedAt?: number;
  expiresAt: number;
}

interface CourseFile {
  type?: string;
  filename?: string;
  filepath?: string;
  filesize?: number;
  fileurl?: string;
  timemodified?: number;
  mimetype?: string;
}

interface CourseModule {
  id?: number;
  name?: string;
  modname?: string;
  instance?: number;
  url?: string;
  visible?: number | boolean;
  description?: string;
  contents?: CourseFile[];
}

interface CourseSection {
  id?: number;
  name?: string;
  section?: number;
  summary?: string;
  visible?: number | boolean;
  modules?: CourseModule[];
}

const FILE_ID_TTL_MS = 60 * 60 * 1000;
const MAX_RAW_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

export class BrowserMoodleClient {
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private page: Page | undefined;
  private opening: Promise<{ context: BrowserContext; page: Page }> | undefined;
  private readonly fileRefs = new Map<string, FileRef>();

  constructor(private readonly config: BrowserMoodleConfig) {}

  get profileExists(): boolean {
    return fs.existsSync(this.config.profileDirectory)
      || fs.existsSync(browserStorageStatePath(this.config.profileDirectory));
  }

  async status() {
    const info = await this.ajax<Record<string, unknown>>("core_webservice_get_site_info", {});
    return {
      transport: "browser-session",
      site: this.config.siteUrl,
      authenticated: true,
      siteName: stringField(info, "sitename") ?? stringField(info, "siteurl") ?? "UCL Moodle",
      moodleRelease: stringField(info, "release"),
      moodleVersion: stringField(info, "version"),
    };
  }

  async courses() {
    const data = await this.ajax<Record<string, unknown>>(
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
  }

  async courseContents(courseId: number): Promise<CourseSection[]> {
    const data = await this.ajax<unknown>("core_course_get_contents", { courseid: courseId });
    return Array.isArray(data) ? data.filter(isRecord) as CourseSection[] : [];
  }

  async outline(courseId: number) {
    const sections = await this.courseContents(courseId);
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
        })),
      })),
    };
  }

  async resources(courseId: number) {
    this.pruneFileRefs();
    const sections = await this.courseContents(courseId);

    return {
      courseId,
      sections: sections.map((section) => {
        const resources: Array<Record<string, unknown>> = [];
        const links: Array<Record<string, unknown>> = [];

        for (const module of section.modules ?? []) {
          const moduleId = typeof module.id === "number" ? module.id : undefined;
          if (!moduleId) continue;

          const moduleUrl = safeSameSiteUrl(module.url, this.config.siteUrl);
          if (moduleUrl) {
            links.push({
              moduleId,
              name: module.name ?? "",
              type: module.modname ?? "unknown",
              url: moduleUrl,
            });
          }

          for (const file of module.contents ?? []) {
            if (file.type !== "file" || !file.filename || !file.fileurl) continue;
            if (!safeSameSiteUrl(file.fileurl, this.config.siteUrl)) continue;

            const fileId = randomUUID();
            const ref: FileRef = {
              courseId,
              moduleId,
              filename: file.filename,
              filepath: file.filepath ?? "/",
              mimeType: file.mimetype ?? "application/octet-stream",
              expiresAt: Date.now() + FILE_ID_TTL_MS,
              ...(typeof file.filesize === "number" ? { size: file.filesize } : {}),
              ...(typeof file.timemodified === "number" ? { modifiedAt: file.timemodified } : {}),
            };
            this.fileRefs.set(fileId, ref);

            resources.push({
              fileId,
              moduleId,
              moduleName: module.name ?? "",
              moduleType: module.modname ?? "unknown",
              filename: ref.filename,
              filepath: ref.filepath,
              mimeType: ref.mimeType,
              ...(typeof ref.size === "number" ? { size: ref.size } : {}),
              ...(typeof ref.modifiedAt === "number" ? { modifiedAt: ref.modifiedAt } : {}),
            });
          }
        }

        return {
          id: section.id,
          number: section.section,
          name: section.name ?? "",
          resources,
          links,
        };
      }),
      fileIdTtlMinutes: FILE_ID_TTL_MS / 60_000,
    };
  }

  async fetchResource(fileId: string) {
    this.pruneFileRefs();
    const ref = this.fileRefs.get(fileId);
    if (!ref) {
      throw new Error("Unknown or expired fileId. Call moodle_resources again to obtain a fresh fileId.");
    }

    const current = await this.findCurrentFile(ref);
    if (!current.fileurl) throw new Error("Selected Moodle file no longer has a downloadable URL.");

    const response = await this.fetchFileResponse(current.fileurl);
    const contentLength = Number(response.headers()["content-length"] ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_RAW_DOWNLOAD_BYTES) {
      throw new Error(`Selected Moodle file exceeds the ${MAX_RAW_DOWNLOAD_BYTES / 1024 / 1024} MB raw download limit.`);
    }

    const bytes = await response.body();
    if (bytes.byteLength > MAX_RAW_DOWNLOAD_BYTES) {
      throw new Error(`Selected Moodle file exceeds the ${MAX_RAW_DOWNLOAD_BYTES / 1024 / 1024} MB raw download limit.`);
    }

    const mimeType = normalizeMime(
      response.headers()["content-type"] ?? current.mimetype ?? ref.mimeType,
    );
    const uri = `moodle-browser://resource/${encodeURIComponent(fileId)}/${encodeURIComponent(ref.filename)}`;
    const heading = `**${ref.filename}** (${mimeType || "application/octet-stream"}, ${bytes.byteLength} bytes)`;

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
  }

  async close(): Promise<void> {
    const context = this.context;
    const browser = this.browser;
    this.browser = undefined;
    this.context = undefined;
    this.page = undefined;
    this.opening = undefined;

    if (context) await context.close();
    if (browser?.isConnected()) await browser.close();
  }

  private async ajax<T>(methodname: string, args: Record<string, unknown>): Promise<T> {
    const { page } = await this.ensureAuthenticated();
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

        const payload = await response.json() as Array<{
          error?: boolean;
          data?: unknown;
          exception?: { message?: string; errorcode?: string };
        }>;
        const first = payload?.[0];

        if (!response.ok) throw new Error(`Moodle AJAX HTTP ${response.status}.`);
        if (!first) throw new Error("Moodle AJAX returned an empty response.");
        if (first.error) {
          throw new Error(first.exception?.message ?? first.exception?.errorcode ?? `Moodle AJAX method ${methodname} failed.`);
        }
        return first.data as T;
      },
      { methodname, args, expectedHost },
    );
  }

  private async ensureAuthenticated(): Promise<{ context: BrowserContext; page: Page }> {
    const opened = await this.ensureOpen();
    const dashboardUrl = new URL("/my/courses.php", `${this.config.siteUrl}/`).toString();

    await opened.page.goto(dashboardUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const current = new URL(opened.page.url());
    const expected = new URL(this.config.siteUrl);
    if (current.hostname !== expected.hostname || current.pathname.startsWith("/login/")) {
      throw new Error("UCL Moodle browser session is not authenticated. Run `npm run auth:moodle-browser` locally, complete UCL SSO, then retry.");
    }

    const authenticated = await opened.page.evaluate(() => {
      const bodyClass = document.body?.className ?? "";
      const courseLinkCount = document.querySelectorAll('a[href*="/course/view.php?id="]').length;
      const hasLogoutLink = Boolean(document.querySelector('a[href*="/login/logout.php"]'));
      const hasUserMenu = Boolean(
        document.querySelector('[data-region="user-menu"], .usermenu, [aria-label*="user" i][aria-haspopup="true"]'),
      );
      const maybeM = (window as unknown as {
        M?: { cfg?: { sesskey?: string | null; userid?: string | number | null } };
      }).M;
      return {
        notLoggedIn: bodyClass.split(/\s+/).includes("notloggedin"),
        hasSesskey: typeof maybeM?.cfg?.sesskey === "string" && maybeM.cfg.sesskey.length > 0,
        hasUserId: maybeM?.cfg?.userid !== undefined && maybeM.cfg.userid !== null,
        hasLogoutLink,
        hasUserMenu,
        courseLinkCount,
      };
    });

    const hasIdentitySignal = authenticated.hasUserId
      || authenticated.hasLogoutLink
      || authenticated.hasUserMenu
      || authenticated.courseLinkCount > 0;

    if (authenticated.notLoggedIn || !authenticated.hasSesskey || !hasIdentitySignal) {
      throw new Error(
        "UCL Moodle browser session is not usable or has expired "
        + `(signals: sesskey=${authenticated.hasSesskey}, user=${authenticated.hasUserId}, `
        + `logout=${authenticated.hasLogoutLink}, userMenu=${authenticated.hasUserMenu}, `
        + `courseLinks=${authenticated.courseLinkCount}). `
        + "Run `npm run auth:moodle-browser` locally to refresh it, then retry.",
      );
    }

    return opened;
  }

  private async ensureOpen(): Promise<{ context: BrowserContext; page: Page }> {
    if (this.context && this.page && !this.page.isClosed()) {
      return { context: this.context, page: this.page };
    }
    if (this.opening) return this.opening;
    if (!this.profileExists) {
      throw new Error("No UCL Moodle browser authentication state exists. Run `npm run auth:moodle-browser` locally first.");
    }

    this.opening = (async () => {
      const storageState = browserStorageStatePath(this.config.profileDirectory);
      if (fs.existsSync(storageState)) {
        const browser = await chromium.launch({
          channel: this.config.channel,
          headless: this.config.headless,
        });
        try {
          const context = await browser.newContext({
            storageState,
            viewport: null,
          });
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
        channel: this.config.channel,
        headless: this.config.headless,
        viewport: null,
      });
      const page = context.pages()[0] ?? await context.newPage();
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

  private async findCurrentFile(ref: FileRef): Promise<CourseFile> {
    const sections = await this.courseContents(ref.courseId);
    for (const section of sections) {
      for (const module of section.modules ?? []) {
        if (module.id !== ref.moduleId) continue;
        for (const file of module.contents ?? []) {
          if (file.type !== "file") continue;
          if (file.filename !== ref.filename) continue;
          if ((file.filepath ?? "/") !== ref.filepath) continue;
          if (typeof ref.size === "number" && typeof file.filesize === "number" && file.filesize !== ref.size) continue;
          return file;
        }
      }
    }
    throw new Error("Selected Moodle file is no longer visible in the course. Call moodle_resources again.");
  }

  private async fetchFileResponse(fileUrl: string): Promise<APIResponse> {
    const { context } = await this.ensureAuthenticated();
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
      const response = await context.request.get(candidate, {
        failOnStatusCode: false,
        timeout: 60_000,
        maxRedirects: 10,
      });
      lastStatus = response.status();
      if (response.status() < 200 || response.status() >= 300) continue;

      const finalUrl = new URL(response.url());
      if (finalUrl.hostname !== expected.hostname || finalUrl.pathname.startsWith("/login/")) continue;
      return response;
    }

    throw new Error(`Moodle file download failed${lastStatus ? ` with HTTP ${lastStatus}` : ""}. The session may have expired or the resource may no longer be available.`);
  }

  private pruneFileRefs(): void {
    const now = Date.now();
    for (const [id, ref] of this.fileRefs) {
      if (ref.expiresAt <= now) this.fileRefs.delete(id);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

function numberField(value: Record<string, unknown>, key: string): number | undefined {
  const field = value[key];
  return typeof field === "number" && Number.isFinite(field) ? field : undefined;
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

function normalizeMime(value: string): string {
  return value.split(";", 1)[0]!.trim().toLowerCase();
}

function isTextMime(value: string): boolean {
  return value.startsWith("text/")
    || value === "application/json"
    || value.endsWith("+json")
    || value === "application/xml"
    || value.endsWith("+xml");
}

export function browserProfileDisplayPath(profileDirectory: string): string {
  return path.relative(process.cwd(), profileDirectory) || ".";
}
