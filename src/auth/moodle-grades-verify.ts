import "../load-settings.js";

import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

/**
 * Explicit, opt-in real-account check of moodle_course_grades through the
 * actual local stdio MCP server.
 *
 *   npm run verify:moodle-grades -- [--courses COMP0202,COMP0203] [--details]
 *
 * By default it prints only a redacted shape per course (status, columns,
 * counts, row kinds, grade states): no item names, marks or feedback. With
 * --details it also prints the full parsed report for private comparison with
 * Moodle's own user report on this machine. Never paste --details output into
 * issues, PRs, CI logs or shared chats.
 */

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(result: { isError?: boolean; content?: unknown[] }, name: string): string {
  const text = (Array.isArray(result.content) ? result.content : [])
    .flatMap((item) => (isRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : []))
    .join("\n");
  if (result.isError) throw new Error(text || `${name} returned an MCP error.`);
  return text;
}

function tally(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

function redactedSummary(report: JsonRecord): JsonRecord {
  const items = Array.isArray(report.items) ? report.items.filter(isRecord) : [];
  const grade = (item: JsonRecord) => (isRecord(item.grade) ? String(item.grade.state) : "no-grade-column");
  const total = isRecord(report.courseTotal) ? report.courseTotal : undefined;
  return {
    status: report.status,
    columns: report.columns,
    counts: report.counts,
    rowKinds: tally(items.map((item) => String(item.kind))),
    gradeStates: tally(items.map(grade)),
    activityTypes: tally(items.flatMap((item) => (typeof item.activityType === "string" ? [item.activityType] : []))),
    weightStatuses: tally(
      items.flatMap((item) =>
        isRecord(item.weight) && typeof item.weight.aggregationStatus === "string" ? [item.weight.aggregationStatus] : [],
      ),
    ),
    categoryCount: Array.isArray(report.categories) ? report.categories.length : 0,
    maxCategoryDepth: Math.max(0, ...items.map((item) => (Array.isArray(item.categoryPath) ? item.categoryPath.length : 0))),
    itemsWithFeedback: items.filter((item) => typeof item.feedback === "string" && item.feedback.length > 0).length,
    courseTotalState: total ? grade(total) : null,
    warningCount: Array.isArray(report.warnings) ? report.warnings.length : 0,
    ...(typeof report.reason === "string" ? { reasonPresent: true } : {}),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const details = args.includes("--details");
  const coursesFlag = args.indexOf("--courses");
  const wanted = coursesFlag >= 0
    ? (args[coursesFlag + 1] ?? "").split(",").map((code) => code.trim().toUpperCase()).filter(Boolean)
    : [];

  const client = new Client({ name: "ucl-study-connector-grades-verifier", version: "0.1.0" }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(import.meta.resolve("tsx/cli")), path.resolve("src/index.ts")],
    env: getDefaultEnvironment(),
    stderr: "inherit",
  });
  await client.connect(transport);
  try {
    const tools = await client.listTools();
    const tool = tools.tools.find((candidate) => candidate.name === "moodle_course_grades");
    if (!tool) throw new Error("moodle_course_grades is not registered on the local MCP server.");
    if (tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint !== false) {
      throw new Error("moodle_course_grades does not advertise read-only annotations.");
    }

    const coursesText = textOf(await client.callTool({ name: "moodle_courses", arguments: {} }) as any, "moodle_courses");
    const courses = (JSON.parse(coursesText) as unknown[]).filter(isRecord);
    const selected = courses.filter((course) => {
      if (wanted.length === 0) return true;
      const shortname = String(course.shortname ?? "").toUpperCase();
      const fullname = String(course.fullname ?? "").toUpperCase();
      return wanted.some((code) => shortname.includes(code) || fullname.includes(code));
    });
    if (selected.length === 0) throw new Error("No enrolled course matched --courses.");

    const results: JsonRecord[] = [];
    for (const [index, course] of selected.entries()) {
      const label = wanted.find((code) => `${course.shortname ?? ""} ${course.fullname ?? ""}`.toUpperCase().includes(code))
        ?? `course ${index + 1}`;
      const started = Date.now();
      try {
        const text = textOf(
          await client.callTool({ name: "moodle_course_grades", arguments: { courseId: course.id } }) as any,
          "moodle_course_grades",
        );
        const report = JSON.parse(text) as JsonRecord;
        results.push({ course: label, ms: Date.now() - started, ...redactedSummary(report), ...(details ? { report } : {}) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results.push({ course: label, ms: Date.now() - started, error: message.slice(0, 300) });
      }
    }

    // Enrolment validation must refuse an ID that is not an enrolled course.
    const enrolledIds = new Set(courses.map((course) => course.id));
    let probeId = 999_999_901;
    while (enrolledIds.has(probeId)) probeId += 1;
    const refusal = await client.callTool({ name: "moodle_course_grades", arguments: { courseId: probeId } }) as any;
    const refusedNonEnrolled = refusal.isError === true && /not one of your enrolled/i.test(textOf({ content: refusal.content }, "probe"));

    console.log(JSON.stringify({
      tool: "moodle_course_grades",
      coursesChecked: results.length,
      refusedNonEnrolled,
      privateValuesPrinted: details,
      results,
    }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
