import "dotenv/config";

import { chromium } from "playwright-core";

import { loadConfig } from "../config.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";

function valueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function recordKeys(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.keys(value).sort();
}

function recordsFromContainer(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item));
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item));
  }
  return [];
}

function unionKeys(records: Record<string, unknown>[]): string[] {
  const keys = new Set<string>();
  for (const record of records) for (const key of Object.keys(record)) keys.add(key);
  return [...keys].sort();
}

function typeHistogram(values: unknown[]): Record<string, number> {
  const histogram: Record<string, number> = {};
  for (const value of values) {
    const type = valueType(value);
    histogram[type] = (histogram[type] ?? 0) + 1;
  }
  return histogram;
}

async function main(): Promise<void> {
  const config = loadConfig().moodle;
  const storageState = browserStorageStatePath(config.browserProfile);
  const browser = await chromium.launch({ channel: config.browserChannel, headless: false });

  try {
    const context = await browser.newContext({ storageState, viewport: null });
    try {
      const page = await context.newPage();
      const expectedHost = new URL(config.siteUrl).hostname;
      const dashboardUrl = new URL("/my/courses.php", `${config.siteUrl}/`).toString();
      await page.goto(dashboardUrl, { waitUntil: "networkidle", timeout: 60_000 });

      const courseId = await page.evaluate((expectedHost) => {
        for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/course/view.php?id="]'))) {
          try {
            const url = new URL(anchor.href);
            const id = url.searchParams.get("id");
            if (url.hostname === expectedHost && url.pathname === "/course/view.php" && id && /^\d+$/.test(id)) {
              return Number(id);
            }
          } catch {
            // Ignore malformed links.
          }
        }
        return null;
      }, expectedHost);

      if (!courseId) throw new Error("No authenticated Moodle course link was available for the state-shape probe.");

      const shape = await page.evaluate(async (courseid) => {
        const maybeM = (window as unknown as { M?: { cfg?: { sesskey?: string } } }).M;
        const sesskey = maybeM?.cfg?.sesskey;
        if (!sesskey) throw new Error("Authenticated Moodle page did not expose a sesskey.");

        const methodname = "core_courseformat_get_state";
        const endpoint = `/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${methodname}`;
        const response = await fetch(endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "XMLHttpRequest",
          },
          body: JSON.stringify([{ index: 0, methodname, args: { courseid } }]),
        });

        const payload = await response.json() as Array<{
          error?: boolean;
          data?: unknown;
          exception?: { message?: string; errorcode?: string };
        }>;
        const first = payload?.[0];
        if (!response.ok) throw new Error(`Moodle AJAX HTTP ${response.status}.`);
        if (!first) throw new Error("Moodle AJAX returned an empty response.");
        if (first.error) throw new Error(first.exception?.errorcode ?? first.exception?.message ?? "Moodle course state failed.");

        const rawData = first.data;
        let parsed: unknown = rawData;
        let parseSucceeded = true;
        if (typeof rawData === "string") {
          try {
            parsed = JSON.parse(rawData);
          } catch {
            parseSucceeded = false;
          }
        }

        const root = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : undefined;
        const section = root?.section;
        const cm = root?.cm;

        const toRecords = (value: unknown): Record<string, unknown>[] => {
          if (Array.isArray(value)) {
            return value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item));
          }
          if (typeof value === "object" && value !== null) {
            return Object.values(value).filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item));
          }
          return [];
        };
        const typeOf = (value: unknown): string => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        const keysOf = (records: Record<string, unknown>[]): string[] => {
          const keys = new Set<string>();
          for (const record of records) for (const key of Object.keys(record)) keys.add(key);
          return [...keys].sort();
        };
        const histogram = (values: unknown[]): Record<string, number> => {
          const result: Record<string, number> = {};
          for (const value of values) {
            const type = typeOf(value);
            result[type] = (result[type] ?? 0) + 1;
          }
          return result;
        };

        const sections = toRecords(section);
        const cms = toRecords(cm);
        const cmlists = sections.map((record) => record.cmlist);
        const cmlistEntries = cmlists.flatMap((value) => Array.isArray(value) ? value : []);

        return {
          rawDataType: typeOf(rawData),
          parseSucceeded,
          parsedRootType: typeOf(parsed),
          rootKeys: root ? Object.keys(root).sort() : [],
          sectionContainer: {
            type: typeOf(section),
            recordCount: sections.length,
            objectKeyCount: typeof section === "object" && section !== null && !Array.isArray(section) ? Object.keys(section).length : 0,
            recordKeys: keysOf(sections),
          },
          cmContainer: {
            type: typeOf(cm),
            recordCount: cms.length,
            objectKeyCount: typeof cm === "object" && cm !== null && !Array.isArray(cm) ? Object.keys(cm).length : 0,
            recordKeys: keysOf(cms),
          },
          cmlist: {
            valueTypes: histogram(cmlists),
            arrays: cmlists.filter(Array.isArray).length,
            totalEntries: cmlistEntries.length,
            entryTypes: histogram(cmlistEntries),
          },
          cmFieldPresence: {
            id: cms.filter((record) => "id" in record).length,
            name: cms.filter((record) => "name" in record).length,
            module: cms.filter((record) => "module" in record).length,
            modname: cms.filter((record) => "modname" in record).length,
            sectionid: cms.filter((record) => "sectionid" in record).length,
            sectionnumber: cms.filter((record) => "sectionnumber" in record).length,
            url: cms.filter((record) => "url" in record).length,
          },
          cmFieldTypes: {
            id: histogram(cms.map((record) => record.id)),
            module: histogram(cms.map((record) => record.module)),
            modname: histogram(cms.map((record) => record.modname)),
            sectionid: histogram(cms.map((record) => record.sectionid)),
            sectionnumber: histogram(cms.map((record) => record.sectionnumber)),
          },
        };
      }, courseId);

      console.log(JSON.stringify({
        browserMode: "headed",
        authenticated: true,
        courseStateShape: shape,
        note: "Sanitized state-shape diagnostic: reports only container/field names, types and counts. It omits course names/IDs, module names/IDs, URLs, session values and document content.",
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
  console.error(`Moodle state-shape diagnostic failed: ${message}`);
  process.exitCode = 1;
});
