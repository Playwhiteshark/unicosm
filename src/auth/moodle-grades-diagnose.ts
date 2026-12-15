import "../load-settings.js";

import { chromium, type Page } from "playwright-core";

import { loadConfig } from "../config.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";
import { PAGE_FUNCTION_NAME_SHIM } from "../moodle/grades.js";
import { launchTarget } from "../browser/select.js";

/**
 * Sanitized structural probe of the Moodle grade reports for the stored
 * browser session. It prints table/column/row *shape* only: item names are
 * reduced to their length, and every grade-like value is masked to a pattern
 * (digits -> 9, letters -> a), so no real marks, names or IDs are printed.
 *
 * Usage: npm run diagnose:moodle-grades [-- <courseId>]
 */

type AjaxProbe = { method: string; available: boolean; error?: string };

async function probeAjax(page: Page, methodname: string, args: Record<string, unknown>): Promise<AjaxProbe> {
  try {
    await page.evaluate(
      async ({ methodname, args }) => {
        const sesskey = (window as unknown as { M?: { cfg?: { sesskey?: string } } }).M?.cfg?.sesskey;
        if (!sesskey) throw new Error("no-sesskey");
        const response = await fetch(
          `/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(methodname)}`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify([{ index: 0, methodname, args }]),
          },
        );
        const payload = (await response.json()) as Array<{ error?: boolean; exception?: { errorcode?: string; message?: string } }>;
        const first = payload?.[0];
        if (!first) throw new Error("empty-response");
        if (first.error) throw new Error(first.exception?.errorcode ?? first.exception?.message ?? "moodle-error");
      },
      { methodname, args },
    );
    return { method: methodname, available: true };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const safe = /not available|servicenotavailable/i.test(raw)
      ? "web-service-unavailable"
      : /invalidparameter/i.test(raw)
        ? "invalid-parameter"
        : /nopermission|access|capabilit|required_capability/i.test(raw)
          ? "permission-denied"
          : /no-sesskey/.test(raw)
            ? "no-sesskey"
            : "other-error";
    return { method: methodname, available: false, error: safe };
  }
}

async function settle(page: Page): Promise<void> {
  // Moodle pages poll in the background, so "networkidle" never arrives. Wait
  // out a Cloudflare interstitial instead.
  for (let i = 0; i < 25; i += 1) {
    const title = await page.title().catch(() => "");
    if (!/just a moment|attention required|checking your browser/i.test(title)) break;
    await page.waitForTimeout(1_000);
  }
  await page.waitForTimeout(1_500);
  await page.evaluate(PAGE_FUNCTION_NAME_SHIM);
}

async function tableShape(page: Page) {
  return page.evaluate(() => {
    const mask = (value: string) =>
      value.replace(/\s+/g, " ").trim().replace(/\d/g, "9").replace(/[A-Za-zÀ-ɏ]+/g, (word) => (word.length > 1 ? "aa" : "a")).slice(0, 40);
    const tables = Array.from(document.querySelectorAll("table"));
    return {
      path: location.pathname,
      bodyClasses: (document.body?.className ?? "").split(/\s+/).filter((name) => /^(path|page|pagelayout|theme|format)-/.test(name)),
      generator: document.querySelector<HTMLMetaElement>('meta[name="generator"]')?.content ?? null,
      selects: Array.from(document.querySelectorAll("select")).map((select) => ({
        name: select.getAttribute("name"),
        optionCount: select.querySelectorAll("option").length,
      })),
      tables: tables.map((table) => ({
        classes: table.className,
        id: table.id ? table.id.replace(/\d+/g, "N") : null,
        headers: Array.from(table.querySelectorAll("thead th")).map((th) => ({
          id: th.id || null,
          classes: th.className,
          text: (th.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
        })),
        rows: Array.from(table.querySelectorAll("tbody tr")).slice(0, 80).map((tr) => ({
          classes: tr.className,
          dataAttrs: Array.from(tr.attributes).filter((a) => a.name.startsWith("data-")).map((a) => a.name),
          cells: Array.from(tr.children).map((cell) => {
            const anchor = cell.querySelector<HTMLAnchorElement>("a[href]");
            let linkKind: string | null = null;
            if (anchor) {
              try {
                const url = new URL(anchor.href);
                linkKind = `${url.hostname === location.hostname ? "same" : "other"}:${url.pathname.replace(/\d+/g, "N")}?${[...url.searchParams.keys()].join(",")}`;
              } catch {
                linkKind = "invalid";
              }
            }
            const isName = /column-itemname|itemname/.test(cell.className);
            const text = (cell.textContent ?? "").replace(/\s+/g, " ").trim();
            return {
              tag: cell.tagName.toLowerCase(),
              id: cell.id ? cell.id.replace(/\d+/g, "N") : null,
              classes: cell.className,
              colspan: cell.getAttribute("colspan"),
              headers: cell.getAttribute("headers")?.replace(/\d+/g, "N") ?? null,
              dataAttrs: Array.from(cell.attributes).filter((a) => a.name.startsWith("data-")).map((a) => a.name),
              icons: Array.from(cell.querySelectorAll("img, i.icon")).map((icon) => ({
                tag: icon.tagName.toLowerCase(),
                classes: icon.className.toString().slice(0, 80),
                alt: icon.getAttribute("alt") ?? icon.getAttribute("title") ?? icon.getAttribute("aria-label"),
              })),
              innerClasses: Array.from(new Set(Array.from(cell.querySelectorAll("[class]")).map((el) => el.className.toString()))).slice(0, 12),
              linkKind,
              textLength: text.length,
              masked: isName ? null : mask(text),
              hasDimmed: Boolean(cell.querySelector(".dimmed_text")) || cell.classList.contains("dimmed_text"),
            };
          }),
        })),
        rowCount: table.querySelectorAll("tbody tr").length,
      })),
    };
  });
}

async function main(): Promise<void> {
  const config = loadConfig().moodle;
  const storageState = browserStorageStatePath(config.browserProfile);
  const browser = await chromium.launch({ ...launchTarget(config.browserChannel), headless: config.browserHeadless });
  try {
    const context = await browser.newContext({ storageState, viewport: null });
    const page = await context.newPage();
    await page.goto(new URL("/my/courses.php", `${config.siteUrl}/`).toString(), { waitUntil: "load", timeout: 60_000 });
    await settle(page);
    const authenticated = await page.evaluate(() => {
      const sesskey = (window as unknown as { M?: { cfg?: { sesskey?: string } } }).M?.cfg?.sesskey;
      return Boolean(sesskey) && !document.body.className.split(/\s+/).includes("notloggedin");
    });
    if (!authenticated) throw new Error("Stored Moodle state is not authenticated.");

    const argCourse = Number(process.argv[2]);
    const courseIds = await page.evaluate(() =>
      Array.from(new Set(Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/course/view.php?id="]'))
        .map((anchor) => new URL(anchor.href).searchParams.get("id"))
        .filter((id): id is string => Boolean(id && /^\d+$/.test(id))))),
    );
    const courseId = Number.isSafeInteger(argCourse) && argCourse > 0 ? argCourse : Number(courseIds[0]);
    if (!courseIds.includes(String(courseId))) throw new Error("Pass a course ID from your own Moodle dashboard.");

    const ajaxProbes = [
      await probeAjax(page, "gradereport_user_get_grade_items", { courseid: courseId }),
      await probeAjax(page, "gradereport_user_get_grades_table", { courseid: courseId }),
      await probeAjax(page, "gradereport_overview_get_course_grades", {}),
      await probeAjax(page, "core_grades_get_enrolled_users_for_selector", { courseid: courseId }),
    ];

    const userReport = new URL("/grade/report/user/index.php", `${config.siteUrl}/`);
    userReport.searchParams.set("id", String(courseId));
    await page.goto(userReport.toString(), { waitUntil: "load", timeout: 60_000 });
    await settle(page);
    const user = await tableShape(page);

    const overview = new URL("/grade/report/overview/index.php", `${config.siteUrl}/`);
    overview.searchParams.set("id", String(courseId));
    await page.goto(overview.toString(), { waitUntil: "load", timeout: 60_000 });
    await settle(page);
    const overviewShape = await tableShape(page);

    console.log(JSON.stringify({
      note: "Sanitized structure only: names reduced to length, values masked.",
      detectedCourseCount: courseIds.length,
      ajaxProbes,
      userReport: user,
      overviewReport: overviewShape,
    }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message.replace(/sesskey=[^&\s]+/gi, "sesskey=<redacted>") : "diagnose failed");
  process.exitCode = 1;
});
