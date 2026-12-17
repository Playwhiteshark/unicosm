export const PRODUCTION_TOOL_NAMES = [
  "connector_status",
  "document_cache_status",
  "document_search",
  "moodle_status",
  "moodle_courses",
  "moodle_course_outline",
  "moodle_find_activity",
  "moodle_announcements",
  "moodle_changes",
  "moodle_course_grades",
  "moodle_quiz_results",
  "moodle_resources",
  "moodle_read_resource",
  "moodle_recordings",
  "moodle_recording_transcript",
  "union_status",
  "union_account_section",
  "reading_list_for_module",
  "reading_list_items",
  "library_search",
  "library_record",
  "library_suggest",
  "library_cite",
  "ucl_discovery_record",
  "timetable_events",
  "timetable_next",
  "study_spaces",
] as const;

export type ProductionToolName = typeof PRODUCTION_TOOL_NAMES[number];

/**
 * Approved tools the connector registers whatever the university profile:
 * connector_status, the document cache and the core Moodle tools. The rest
 * (recordings, union, reading lists, library, discovery) exist only when that
 * module is switched on, so a helper must not require them.
 */
export const CORE_PRODUCTION_TOOL_NAMES = [
  "connector_status",
  "document_cache_status",
  "document_search",
  "moodle_status",
  "moodle_courses",
  "moodle_course_outline",
  "moodle_find_activity",
  "moodle_announcements",
  "moodle_changes",
  "moodle_course_grades",
  "moodle_quiz_results",
  "moodle_resources",
  "moodle_read_resource",
] as const satisfies readonly ProductionToolName[];

const CORE_PRODUCTION_TOOL_SET = new Set<string>(CORE_PRODUCTION_TOOL_NAMES);

export function isCoreProductionTool(name: string): boolean {
  return CORE_PRODUCTION_TOOL_SET.has(name);
}

/** Split an audit's missing tools into required core tools and optional-module tools. */
export function splitMissingTools(missing: readonly ProductionToolName[]): {
  core: ProductionToolName[];
  optional: ProductionToolName[];
} {
  return {
    core: missing.filter((name) => isCoreProductionTool(name)),
    optional: missing.filter((name) => !isCoreProductionTool(name)),
  };
}

export type ProductionToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export function expectedProductionToolAnnotations(
  name: ProductionToolName,
): ProductionToolAnnotations {
  if (name === "moodle_read_resource" || name === "moodle_recording_transcript") {
    return {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    };
  }
  return {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
}

export function assertProductionToolAnnotations(
  name: ProductionToolName,
  annotations: unknown,
): void {
  if (!isRecord(annotations)) {
    throw new Error(`Remote tool ${name} did not advertise tool annotations.`);
  }
  const expected = expectedProductionToolAnnotations(name);
  for (const [key, value] of Object.entries(expected)) {
    if (annotations[key] !== value) {
      throw new Error(`Remote tool ${name} advertised an unexpected ${key} value.`);
    }
  }
}

export const PRODUCTION_MAX_ARGUMENT_BYTES = 64 * 1024;
export const PRODUCTION_MAX_RESULT_BYTES = 1024 * 1024;
export const PRODUCTION_TOOL_DEADLINE_MS = 90_000;

const PRODUCTION_TOOL_SET = new Set<string>(PRODUCTION_TOOL_NAMES);

export type AssistantToolDescriptor = {
  name: ProductionToolName;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

export type ProductionToolAudit = {
  approved: AssistantToolDescriptor[];
  missing: ProductionToolName[];
  blockedDiscovered: string[];
};

type ToolResultLike = {
  isError?: boolean | undefined;
  content?: unknown[] | undefined;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isProductionToolName(name: string): name is ProductionToolName {
  return PRODUCTION_TOOL_SET.has(name);
}

export function assertProductionToolName(name: string): ProductionToolName {
  if (!isProductionToolName(name)) {
    throw new Error(`Tool is not approved for assistant transport: ${name}`);
  }
  return name;
}

export function auditProductionTools(discovered: readonly unknown[]): ProductionToolAudit {
  const byName = new Map<ProductionToolName, AssistantToolDescriptor>();
  const blocked = new Set<string>();

  for (const raw of discovered) {
    if (!isRecord(raw) || typeof raw.name !== "string") continue;
    const name = raw.name;
    if (!isProductionToolName(name)) {
      blocked.add(name);
      continue;
    }
    if (byName.has(name)) {
      throw new Error(`Duplicate approved MCP tool discovered: ${name}`);
    }
    if (!isRecord(raw.inputSchema)) {
      throw new Error(`Approved MCP tool has no object input schema: ${name}`);
    }

    const descriptor: AssistantToolDescriptor = {
      name,
      inputSchema: raw.inputSchema,
      ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      ...(typeof raw.description === "string" ? { description: raw.description } : {}),
      ...(isRecord(raw.annotations) ? { annotations: raw.annotations } : {}),
    };
    byName.set(name, descriptor);
  }

  const approved = PRODUCTION_TOOL_NAMES.flatMap((name) => {
    const descriptor = byName.get(name);
    return descriptor ? [descriptor] : [];
  });
  const missing = PRODUCTION_TOOL_NAMES.filter((name) => !byName.has(name));

  return {
    approved,
    missing,
    blockedDiscovered: [...blocked].sort(),
  };
}

export function assertArgumentsWithinProductionLimit(argumentsValue: Record<string, unknown>): void {
  let encoded: string;
  try {
    encoded = JSON.stringify(argumentsValue);
  } catch (error) {
    throw new Error(`Tool arguments are not JSON-serializable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const bytes = Buffer.byteLength(encoded, "utf8");
  if (bytes > PRODUCTION_MAX_ARGUMENT_BYTES) {
    throw new Error(`Tool arguments exceed the ${PRODUCTION_MAX_ARGUMENT_BYTES} byte production limit.`);
  }
}

export function normalizeProductionToolResult(
  name: string,
  result: ToolResultLike,
  maxBytes = PRODUCTION_MAX_RESULT_BYTES,
): string {
  const content = Array.isArray(result.content) ? result.content : [];
  const text: string[] = [];

  for (const item of content) {
    if (!isRecord(item) || item.type !== "text" || typeof item.text !== "string") {
      throw new Error(`${name} returned non-text MCP content, which is blocked from assistant transport.`);
    }
    text.push(item.text);
  }

  const joined = text.join("\n");
  if (result.isError) {
    throw new Error(joined || `${name} returned an MCP error.`);
  }
  if (text.length === 0) {
    throw new Error(`${name} returned no text content.`);
  }

  const bytes = Buffer.byteLength(joined, "utf8");
  if (bytes > maxBytes) {
    throw new Error(`${name} result exceeds the ${maxBytes} byte production limit.`);
  }
  return joined;
}
