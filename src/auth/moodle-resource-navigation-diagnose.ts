import "../load-settings.js";

import type { Page } from "playwright-core";

import { loadConfig } from "../config.js";
import { BrowserMoodleClient } from "../moodle/browser-client.js";

type JsonRecord = Record<string, unknown>;

type DebugBrowserAccess = {
  ensureAuthenticated(): Promise<{ page: Page }>;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneBasedIndex(args: string[], flag: string): number {
  const position = args.indexOf(flag);
  const raw = position >= 0 ? args[position + 1] : undefined;
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new Error(`${flag} requires a positive 1-based integer.`);
  }
  return Number(raw);
}

function redactError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/https?:\/\/[^\s)]+/gi, "<redacted-url>")
    .replace(/sesskey=[^&\s]+/gi, "sesskey=<redacted>")
    .replace(/token=[^&\s]+/gi, "token=<redacted>");
}

function contentDispositionKind(value: string | undefined): "attachment" | "inline" | "other" | "none" {
  if (!value) return "none";
  const lower = value.toLowerCase();
  if (lower.includes("attachment")) return "attachment";
  if (lower.includes("inline")) return "inline";
  return "other";
}

function normalizeMime(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const courseIndex = oneBasedIndex(args, "--course");
  const resourceIndex = oneBasedIndex(args, "--resource");

  const config = loadConfig();
  const client = new BrowserMoodleClient({
    siteUrl: config.moodle.siteUrl,
    profileDirectory: config.moodle.browserProfile,
    channel: config.moodle.browserChannel,
    headless: config.moodle.browserHeadless,
  });

  try {
    const courses = await client.courses();
    const course = courses[courseIndex - 1];
    if (!course || typeof course.id !== "number") {
      throw new Error(`Course index ${courseIndex} is out of range (1-${courses.length}).`);
    }

    const payload = await client.resources(course.id);
    const selectable: Array<{ moduleId: number; moduleName: string }> = [];
    const links: Array<{ moduleId: number; type: string; url: string }> = [];

    for (const section of payload.sections) {
      for (const resource of section.resources) {
        if (!isRecord(resource) || typeof resource.moduleId !== "number") continue;
        selectable.push({
          moduleId: resource.moduleId,
          moduleName: typeof resource.moduleName === "string" ? resource.moduleName : "Unnamed resource",
        });
      }
      for (const link of section.links) {
        if (!isRecord(link)
          || typeof link.moduleId !== "number"
          || typeof link.type !== "string"
          || typeof link.url !== "string") continue;
        links.push({ moduleId: link.moduleId, type: link.type, url: link.url });
      }
    }

    const selected = selectable[resourceIndex - 1];
    if (!selected) {
      throw new Error(`Resource index ${resourceIndex} is out of range (1-${selectable.length}).`);
    }
    const link = links.find((candidate) => candidate.moduleId === selected.moduleId && candidate.type === "resource");
    if (!link) throw new Error("Selected resource has no same-site Moodle activity URL.");

    const debugAccess = client as unknown as DebugBrowserAccess;
    const { page } = await debugAccess.ensureAuthenticated();
    const expectedHost = new URL(config.moodle.siteUrl).hostname;

    const downloadPromise = page.waitForEvent("download", { timeout: 10_000 }).catch(() => undefined);
    let navigationResponse: Awaited<ReturnType<Page["goto"]>> | undefined;
    let navigationError: string | undefined;

    try {
      navigationResponse = await page.goto(link.url, {
        waitUntil: "commit",
        timeout: 60_000,
      }) ?? undefined;
    } catch (error) {
      navigationError = redactError(error);
    }

    const download = await downloadPromise;
    const responseUrl = navigationResponse?.url();
    const pageUrl = page.url();
    const finalUrl = responseUrl || pageUrl;
    let finalPath: string | undefined;
    let stayedOnExpectedHost = false;
    try {
      const parsed = new URL(finalUrl);
      stayedOnExpectedHost = parsed.hostname === expectedHost;
      finalPath = stayedOnExpectedHost ? parsed.pathname : "<off-host>";
    } catch {
      finalPath = undefined;
    }

    let downloadFailure: string | null | undefined;
    let suggestedFilename: string | undefined;
    if (download) {
      suggestedFilename = download.suggestedFilename();
      downloadFailure = await download.failure();
    }

    const headers = navigationResponse?.headers() ?? {};
    console.log(JSON.stringify({
      browserMode: config.moodle.browserHeadless ? "headless" : "headed",
      authenticated: true,
      selected: {
        courseIndex,
        resourceIndex,
        resourceName: selected.moduleName,
      },
      navigation: {
        status: navigationResponse?.status(),
        stayedOnExpectedHost,
        finalPath,
        mimeType: normalizeMime(headers["content-type"]),
        contentDisposition: contentDispositionKind(headers["content-disposition"]),
        downloadEvent: Boolean(download),
        suggestedFilename,
        downloadFailure,
        navigationError,
      },
      note: "Sanitized diagnostic: performs only the explicitly selected resource navigation and reports status/path/MIME/download behavior. It does not print cookies, sesskeys, token values, pluginfile URLs, file bytes or document contents.",
    }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Moodle resource navigation diagnostic failed: ${redactError(error)}`);
  process.exitCode = 1;
});
