import "../load-settings.js";

import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

type JsonRecord = Record<string, unknown>;

type ToolResult = {
  isError?: boolean;
  content?: unknown[];
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textParts(result: ToolResult): string[] {
  if (!Array.isArray(result.content)) return [];
  return result.content.flatMap((item) => {
    if (!isRecord(item) || item.type !== "text" || typeof item.text !== "string") return [];
    return [item.text];
  });
}

function toolFailure(name: string, result: ToolResult): Error {
  const text = textParts(result).join("\n").trim();
  return new Error(text || `${name} returned an MCP error.`);
}

function parseJsonToolResult(name: string, result: ToolResult): unknown {
  if (result.isError) throw toolFailure(name, result);
  const text = textParts(result)[0];
  if (!text) throw new Error(`${name} returned no text payload.`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${name} returned non-JSON text.`);
  }
}

function oneBasedIndex(args: string[], flag: string): number | undefined {
  const position = args.indexOf(flag);
  if (position < 0) return undefined;
  const raw = args[position + 1];
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new Error(`${flag} requires a positive 1-based integer.`);
  }
  return Number(raw);
}

function stringFlag(args: string[], flag: string): string | undefined {
  const position = args.indexOf(flag);
  return position >= 0 ? args[position + 1] : undefined;
}

function courseRows(value: unknown): Array<{ id: number; name: string; shortname: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "number") return [];
    return [{
      id: item.id,
      name: typeof item.fullname === "string" ? item.fullname : "Unnamed course",
      shortname: typeof item.shortname === "string" ? item.shortname : "",
    }];
  });
}

function outlineSummary(value: unknown): { sectionCount: number; moduleCount: number } {
  if (!isRecord(value) || !Array.isArray(value.sections)) return { sectionCount: 0, moduleCount: 0 };
  return {
    sectionCount: value.sections.length,
    moduleCount: value.sections.reduce((total, section) => {
      if (!isRecord(section) || !Array.isArray(section.modules)) return total;
      return total + section.modules.length;
    }, 0),
  };
}

type SelectableResource = {
  fileId: string;
  moduleName: string;
  sectionName: string;
};

function selectableResources(value: unknown): SelectableResource[] {
  if (!isRecord(value) || !Array.isArray(value.sections)) return [];
  const rows: SelectableResource[] = [];
  for (const section of value.sections) {
    if (!isRecord(section) || !Array.isArray(section.resources)) continue;
    const sectionName = typeof section.name === "string" ? section.name : "";
    for (const resource of section.resources) {
      if (!isRecord(resource) || typeof resource.fileId !== "string") continue;
      rows.push({
        fileId: resource.fileId,
        moduleName: typeof resource.moduleName === "string" ? resource.moduleName : "Unnamed resource",
        sectionName,
      });
    }
  }
  return rows;
}

function resourceLinkCount(value: unknown): number {
  if (!isRecord(value) || !Array.isArray(value.sections)) return 0;
  return value.sections.reduce((total, section) => {
    if (!isRecord(section) || !Array.isArray(section.links)) return total;
    return total + section.links.length;
  }, 0);
}

function pdfIntegrity(bytes: Buffer): JsonRecord {
  const head = bytes.subarray(0, Math.min(bytes.length, 1024)).toString("latin1");
  const tail = bytes.subarray(Math.max(0, bytes.length - 4096)).toString("latin1");
  const headerOffset = head.indexOf("%PDF-");
  return {
    hasPdfHeader: headerOffset >= 0,
    ...(headerOffset >= 0 ? { pdfHeaderOffset: headerOffset } : {}),
    hasPdfEofMarker: tail.includes("%%EOF"),
    looksLikeHtml: /^\s*<(?:!doctype\s+html|html|head|body|embed|iframe)\b/i.test(head),
  };
}

function summarizeFetched(result: ToolResult): JsonRecord {
  if (result.isError) throw toolFailure("moodle_fetch_resource", result);
  const summary: JsonRecord = { contentTypes: [], resourceParts: 0, byteLength: 0 };
  if (!Array.isArray(result.content)) return summary;

  const contentTypes: string[] = [];
  let resourceParts = 0;
  let byteLength = 0;
  let mimeType: string | undefined;
  let heading: string | undefined;
  let firstBinary: Buffer | undefined;

  for (const item of result.content) {
    if (!isRecord(item) || typeof item.type !== "string") continue;
    contentTypes.push(item.type);
    if (item.type === "text" && typeof item.text === "string" && !heading) {
      heading = item.text.slice(0, 300);
    }
    if (item.type !== "resource" || !isRecord(item.resource)) continue;
    resourceParts += 1;
    if (typeof item.resource.mimeType === "string") mimeType = item.resource.mimeType;
    if (typeof item.resource.blob === "string") {
      const bytes = Buffer.from(item.resource.blob, "base64");
      byteLength += bytes.byteLength;
      firstBinary ??= bytes;
    } else if (typeof item.resource.text === "string") {
      byteLength += Buffer.byteLength(item.resource.text, "utf8");
    }
  }

  summary.contentTypes = contentTypes;
  summary.resourceParts = resourceParts;
  summary.byteLength = byteLength;
  if (mimeType) summary.mimeType = mimeType;
  if (heading) summary.heading = heading;
  if (mimeType?.split(";", 1)[0]?.trim().toLowerCase() === "application/pdf" && firstBinary) {
    summary.pdfIntegrity = pdfIntegrity(firstBinary);
  }
  return summary;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const courseIndex = oneBasedIndex(args, "--course");
  const resourceIndex = oneBasedIndex(args, "--resource");
  const verify = args.includes("--verify");
  const scanResources = args.includes("--scan-resources");
  const format = stringFlag(args, "--format") ?? "markdown";

  if (resourceIndex !== undefined && courseIndex === undefined) {
    throw new Error("--resource requires --course.");
  }
  if (verify && resourceIndex === undefined) {
    throw new Error("--verify requires an explicitly selected --resource.");
  }
  if (scanResources && (courseIndex !== undefined || resourceIndex !== undefined || verify)) {
    throw new Error("--scan-resources is a metadata-only whole-course scan and cannot be combined with --course, --resource, or --verify.");
  }
  if (format !== "markdown" && format !== "text") {
    throw new Error("--format must be markdown or text.");
  }

  const client = new Client(
    { name: "ucl-study-connector-verifier", version: "0.1.0" },
    { capabilities: {} },
  );
  const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [tsxCli, path.resolve("src/index.ts")],
    env: getDefaultEnvironment(),
    stderr: "inherit",
  });

  await client.connect(transport);
  try {
    const statusResult = await client.callTool({ name: "moodle_status", arguments: {} }) as ToolResult;
    const status = parseJsonToolResult("moodle_status", statusResult);

    const coursesResult = await client.callTool({ name: "moodle_courses", arguments: {} }) as ToolResult;
    const courses = courseRows(parseJsonToolResult("moodle_courses", coursesResult));

    if (scanResources) {
      const scannedCourses: Array<{
        index: number;
        name: string;
        shortname: string;
        selectableResourceCount: number;
        activityLinkCount: number;
      }> = [];

      for (const [index, course] of courses.entries()) {
        const resourcesResult = await client.callTool({
          name: "moodle_resources",
          arguments: { courseId: course.id },
        }) as ToolResult;
        const resourcesPayload = parseJsonToolResult("moodle_resources", resourcesResult);
        scannedCourses.push({
          index: index + 1,
          name: course.name,
          shortname: course.shortname,
          selectableResourceCount: selectableResources(resourcesPayload).length,
          activityLinkCount: resourceLinkCount(resourcesPayload),
        });
      }

      const coursesWithResources = scannedCourses.filter((course) => course.selectableResourceCount > 0);
      console.log(JSON.stringify({
        status,
        courses: scannedCourses,
        coursesWithSelectableResources: coursesWithResources.map((course) => course.index),
        downloaded: false,
        next: coursesWithResources.length > 0
          ? "Inspect one listed course with: npm run verify:moodle-mcp -- --course <index>"
          : "No enrolled course currently exposes a Moodle resource activity through the supported transport.",
        note: "Metadata-only scan: moodle_resources was called for each course, but no selected file was fetched or read. Temporary fileIds are not printed and expire with this process.",
      }, null, 2));
      return;
    }

    if (courseIndex === undefined) {
      console.log(JSON.stringify({
        status,
        courses: courses.map((course, index) => ({
          index: index + 1,
          name: course.name,
          shortname: course.shortname,
        })),
        next: "Choose a course with: npm run verify:moodle-mcp -- --course <index>, or scan resource counts without downloading: npm run verify:moodle-mcp -- --scan-resources",
      }, null, 2));
      return;
    }

    const course = courses[courseIndex - 1];
    if (!course) throw new Error(`Course index ${courseIndex} is out of range (1-${courses.length}).`);

    const outlineResult = await client.callTool({
      name: "moodle_course_outline",
      arguments: { courseId: course.id },
    }) as ToolResult;
    const outline = parseJsonToolResult("moodle_course_outline", outlineResult);

    const resourcesResult = await client.callTool({
      name: "moodle_resources",
      arguments: { courseId: course.id },
    }) as ToolResult;
    const resourcesPayload = parseJsonToolResult("moodle_resources", resourcesResult);
    const resources = selectableResources(resourcesPayload);

    if (resourceIndex === undefined) {
      console.log(JSON.stringify({
        status,
        selectedCourse: {
          index: courseIndex,
          name: course.name,
          ...outlineSummary(outline),
          activityLinkCount: resourceLinkCount(resourcesPayload),
        },
        selectableResources: resources.map((resource, index) => ({
          index: index + 1,
          name: resource.moduleName,
          section: resource.sectionName,
        })),
        downloaded: false,
        next: resources.length > 0
          ? `Choose a document with: npm run verify:moodle-mcp -- --course ${courseIndex} --resource <index> --verify`
          : "This course has no selectable Moodle resource activities. Find a course that does with: npm run verify:moodle-mcp -- --scan-resources",
      }, null, 2));
      return;
    }

    const resource = resources[resourceIndex - 1];
    if (!resource) {
      throw new Error(`Resource index ${resourceIndex} is out of range (1-${resources.length}).`);
    }
    if (!verify) {
      throw new Error("Fetching is intentionally gated. Add --verify to explicitly fetch/read the selected resource.");
    }

    const fetchedResult = await client.callTool({
      name: "moodle_fetch_resource",
      arguments: { fileId: resource.fileId },
    }) as ToolResult;
    const fetched = summarizeFetched(fetchedResult);

    let extraction: JsonRecord;
    let extractionFailed = false;
    const readResult = await client.callTool({
      name: "moodle_read_resource",
      arguments: { fileId: resource.fileId, format },
    }) as ToolResult;

    if (readResult.isError) {
      extractionFailed = true;
      extraction = {
        ok: false,
        error: toolFailure("moodle_read_resource", readResult).message,
      };
    } else {
      const readText = textParts(readResult).join("\n");
      if (!readText.trim()) {
        extractionFailed = true;
        extraction = { ok: false, error: "moodle_read_resource returned no extracted text." };
      } else {
        extraction = {
          ok: true,
          format,
          characterCount: readText.length,
          preview: readText.slice(0, 1200),
        };
      }
    }

    console.log(JSON.stringify({
      status,
      selectedCourse: {
        index: courseIndex,
        name: course.name,
        ...outlineSummary(outline),
      },
      selectedResource: {
        index: resourceIndex,
        name: resource.moduleName,
        section: resource.sectionName,
      },
      rawFetch: fetched,
      extraction,
      note: "The selected resource was explicitly fetched and read through the public MCP tool surface in one MCP server process. Raw-file integrity metadata is shown even when extraction fails; document contents remain bounded to the extraction preview only.",
    }, null, 2));

    if (extractionFailed) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Moodle MCP verification failed: ${message}`);
  process.exitCode = 1;
});
