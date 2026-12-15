import "../load-settings.js";

import path from "node:path";

import { chromium, type Page } from "playwright-core";

import { loadConfig } from "../config.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";
import { launchTarget } from "../browser/select.js";

type AjaxProbe = {
  method: string;
  available: boolean;
  error?: string;
};

async function probeAjax(page: Page, methodname: string, args: Record<string, unknown>): Promise<AjaxProbe> {
  try {
    const result = await page.evaluate(
      async ({ methodname, args }) => {
        const maybeM = (window as unknown as { M?: { cfg?: { sesskey?: string } } }).M;
        const sesskey = maybeM?.cfg?.sesskey;
        if (!sesskey) throw new Error("no-sesskey");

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
          exception?: { message?: string; errorcode?: string };
        }>;
        const first = payload?.[0];
        if (!response.ok) throw new Error(`http-${response.status}`);
        if (!first) throw new Error("empty-response");
        if (first.error) throw new Error(first.exception?.errorcode ?? first.exception?.message ?? "moodle-error");
        return true;
      },
      { methodname, args },
    );
    return { method: methodname, available: result === true };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const safe = /web service is not available/i.test(raw)
      ? "web-service-unavailable"
      : /no-sesskey/i.test(raw)
        ? "no-sesskey"
        : /invalidparameter/i.test(raw)
          ? "invalid-parameter"
          : /access|permission|capabilit/i.test(raw)
            ? "permission-denied"
            : "other-error";
    return { method: methodname, available: false, error: safe };
  }
}

async function main(): Promise<void> {
  const config = loadConfig().moodle;
  const storageState = browserStorageStatePath(config.browserProfile);
  const browser = await chromium.launch({ ...launchTarget(config.browserChannel), headless: false });

  try {
    const context = await browser.newContext({ storageState, viewport: null });
    try {
      const observedAjaxMethods = new Set<string>();
      const page = await context.newPage();
      page.on("request", (request) => {
        try {
          const url = new URL(request.url());
          if (url.hostname !== new URL(config.siteUrl).hostname || url.pathname !== "/lib/ajax/service.php") return;
          const info = url.searchParams.get("info");
          if (info) for (const name of info.split(",")) if (name) observedAjaxMethods.add(name);
          const postData = request.postData();
          if (!postData) return;
          const body = JSON.parse(postData) as unknown;
          if (!Array.isArray(body)) return;
          for (const item of body) {
            if (typeof item === "object" && item !== null && "methodname" in item) {
              const value = (item as { methodname?: unknown }).methodname;
              if (typeof value === "string" && value) observedAjaxMethods.add(value);
            }
          }
        } catch {
          // Sanitized best-effort observation only.
        }
      });

      const dashboardUrl = new URL("/my/courses.php", `${config.siteUrl}/`).toString();
      await page.goto(dashboardUrl, { waitUntil: "networkidle", timeout: 60_000 });

      const expectedHost = new URL(config.siteUrl).hostname;
      const dashboard = await page.evaluate((expectedHost) => {
        const bodyClass = document.body?.className ?? "";
        const maybeM = (window as unknown as { M?: { cfg?: { sesskey?: string | null } } }).M;
        const courseIds = new Set<string>();
        for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/course/view.php?id="]'))) {
          try {
            const url = new URL(anchor.href);
            if (url.hostname !== expectedHost || url.pathname !== "/course/view.php") continue;
            const id = url.searchParams.get("id");
            if (id && /^\d+$/.test(id)) courseIds.add(id);
          } catch {
            // Ignore malformed links.
          }
        }
        return {
          authenticated: !bodyClass.split(/\s+/).includes("notloggedin")
            && typeof maybeM?.cfg?.sesskey === "string"
            && maybeM.cfg.sesskey.length > 0
            && courseIds.size > 0,
          generator: document.querySelector<HTMLMetaElement>('meta[name="generator"]')?.content ?? null,
          courseIds: [...courseIds],
          selectorCounts: {
            dashboardCards: document.querySelectorAll(".dashboard-card").length,
            courseInfoContainers: document.querySelectorAll(".course-info-container").length,
            dataCourseId: document.querySelectorAll("[data-course-id], [data-courseid]").length,
            courseLinks: document.querySelectorAll('a[href*="/course/view.php?id="]').length,
          },
        };
      }, expectedHost);

      if (!dashboard.authenticated || dashboard.courseIds.length === 0) {
        throw new Error("Stored Moodle state did not produce an authenticated dashboard with course links.");
      }

      const firstCourseId = Number(dashboard.courseIds[0]);
      const ajaxProbes = [
        await probeAjax(page, "core_course_get_enrolled_courses_by_timeline_classification", {
          classification: "all",
          limit: 0,
          offset: 0,
          sort: "fullname",
          customfieldname: "",
          customfieldvalue: "",
          searchvalue: "",
        }),
        await probeAjax(page, "core_course_get_contents", { courseid: firstCourseId }),
      ];

      const courseUrl = new URL("/course/view.php", `${config.siteUrl}/`);
      courseUrl.searchParams.set("id", String(firstCourseId));
      await page.goto(courseUrl.toString(), { waitUntil: "networkidle", timeout: 60_000 });

      const courseSurface = await page.evaluate(() => {
        const activityLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/mod/"]'));
        const moduleTypes = new Set<string>();
        const pathKinds = new Map<string, number>();
        for (const anchor of activityLinks) {
          try {
            const url = new URL(anchor.href);
            const match = url.pathname.match(/^\/mod\/([^/]+)\//);
            if (match?.[1]) moduleTypes.add(match[1]);
            const key = match?.[1] ?? "other";
            pathKinds.set(key, (pathKinds.get(key) ?? 0) + 1);
          } catch {
            // Ignore malformed links.
          }
        }

        return {
          sectionSelectors: {
            liSection: document.querySelectorAll("li.section").length,
            courseSection: document.querySelectorAll(".course-section").length,
            dataSectionId: document.querySelectorAll("[data-sectionid]").length,
            dataForSection: document.querySelectorAll('[data-for="section"]').length,
          },
          activitySelectors: {
            liActivity: document.querySelectorAll("li.activity").length,
            activityClass: document.querySelectorAll(".activity").length,
            dataActivityName: document.querySelectorAll("[data-activityname]").length,
            dataCmid: document.querySelectorAll("[data-cmid]").length,
            dataModuleId: document.querySelectorAll("[data-moduleid]").length,
          },
          activityLinkCount: activityLinks.length,
          moduleTypes: [...moduleTypes].sort(),
          moduleLinkCounts: Object.fromEntries([...pathKinds.entries()].sort(([a], [b]) => a.localeCompare(b))),
          directPluginfileLinkCount: document.querySelectorAll('a[href*="/pluginfile.php/"]').length,
          resourceViewLinkCount: document.querySelectorAll('a[href*="/mod/resource/view.php"]').length,
          folderViewLinkCount: document.querySelectorAll('a[href*="/mod/folder/view.php"]').length,
          pageViewLinkCount: document.querySelectorAll('a[href*="/mod/page/view.php"]').length,
          bookViewLinkCount: document.querySelectorAll('a[href*="/mod/book/view.php"]').length,
          urlViewLinkCount: document.querySelectorAll('a[href*="/mod/url/view.php"]').length,
        };
      });

      console.log(JSON.stringify({
        browserMode: "headed",
        authenticated: dashboard.authenticated,
        generator: dashboard.generator,
        detectedCourseCount: dashboard.courseIds.length,
        dashboardSelectors: dashboard.selectorCounts,
        ajaxMethodsObservedFromUclPage: [...observedAjaxMethods].sort(),
        ajaxProbes,
        sampleCourseSurface: courseSurface,
        note: "Sanitized page-surface diagnostic: no course names/IDs, query parameters, cookies, sesskeys, user identity, URLs, document names or document contents are printed.",
      }, null, 2));
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Moodle page surface diagnostic failed: ${message}`);
  process.exitCode = 1;
});
