import { createHash } from "node:crypto";

import { OfficeParser } from "officeparser";

export type ExtractionFormat = "markdown" | "text";

export interface ExtractedDocument {
  filename: string;
  mimeType: string;
  format: ExtractionFormat;
  text: string;
  truncated: boolean;
  warnings: string[];
  contentHash: string;
}

const MAX_INPUT_BYTES = 30 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 750_000;

const MIME_TO_FILE_TYPE: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/msword": "docx",
  "application/vnd.ms-powerpoint": "pptx",
  "application/vnd.ms-excel": "xlsx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "application/epub+zip": "epub",
};

interface TextContent {
  type: "text";
  text: string;
}

interface ResourceContent {
  type: "resource";
  resource: {
    uri?: string;
    mimeType?: string;
    blob?: string;
    text?: string;
  };
}

interface ToolResultLike {
  isError?: boolean;
  content?: Array<TextContent | ResourceContent | Record<string, unknown>>;
}

/**
 * Converts the result of an explicitly selected provider file download into
 * model-friendly text without writing the file to disk. Text resources pass
 * through; binary Office/PDF resources are delegated to officeparser.
 */
export async function extractDownloadedToolResult(
  rawResult: unknown,
  format: ExtractionFormat = "markdown",
): Promise<ExtractedDocument> {
  const result = asToolResult(rawResult);
  if (result.isError) {
    throw new Error(firstText(result) || "Provider returned an error while fetching the document.");
  }

  const resource = findResource(result);
  if (!resource) {
    const text = firstText(result);
    if (!text) throw new Error("Downloaded resource contained neither text nor an embedded file.");

    const parsed = parseUpstreamHeading(text);
    const sourceBytes = Buffer.from(parsed.body, "utf8");
    const limited = limitOutput(parsed.body);
    return {
      filename: parsed.filename ?? "document.txt",
      mimeType: parsed.mimeType ?? "text/plain",
      format: "text",
      text: limited.text,
      truncated: limited.truncated,
      warnings: [],
      contentHash: sha256(sourceBytes),
    };
  }

  if (typeof resource.resource.text === "string") {
    const sourceBytes = Buffer.from(resource.resource.text, "utf8");
    const limited = limitOutput(resource.resource.text);
    return {
      filename: filenameFromUri(resource.resource.uri) ?? "document.txt",
      mimeType: resource.resource.mimeType ?? "text/plain",
      format: "text",
      text: limited.text,
      truncated: limited.truncated,
      warnings: [],
      contentHash: sha256(sourceBytes),
    };
  }

  const blob = resource.resource.blob;
  if (typeof blob !== "string" || blob.length === 0) {
    throw new Error("Embedded resource did not contain file bytes.");
  }

  const bytes = Buffer.from(blob, "base64");
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    throw new Error(`Selected document exceeds the ${MAX_INPUT_BYTES / 1024 / 1024} MB extraction limit.`);
  }

  const mimeType = normalizeMime(resource.resource.mimeType);
  const filename = filenameFromUri(resource.resource.uri) ?? filenameFromText(firstText(result)) ?? "document";
  const fileType = inferOfficeFileType(mimeType, filename);
  if (!fileType) {
    throw new Error(
      `Extraction is not enabled for ${mimeType || "this file type"}. Use moodle_fetch_resource for the raw selected file instead.`,
    );
  }

  const ast = await OfficeParser.parseOffice(new Uint8Array(bytes), {
    fileType: fileType as any,
    extractAttachments: false,
    ocr: false,
    ignoreSlideMasters: true,
    includeRawContent: false,
  });

  const output = await ast.to(format === "markdown" ? "md" : "text");
  if (typeof output.value !== "string") {
    throw new Error("Document parser returned a non-text conversion result.");
  }

  const limited = limitOutput(output.value);
  const warnings = (ast.warnings ?? []).map((warning: unknown) => warningText(warning)).filter(Boolean);
  return {
    filename,
    mimeType: mimeType || "application/octet-stream",
    format,
    text: limited.text,
    truncated: limited.truncated,
    warnings,
    contentHash: sha256(bytes),
  };
}

export function inferOfficeFileType(mimeType: string, filename = ""): string | undefined {
  const normalized = normalizeMime(mimeType);
  if (MIME_TO_FILE_TYPE[normalized]) return MIME_TO_FILE_TYPE[normalized];

  const match = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  const extension = match?.[1];
  if (extension && ["pdf", "docx", "pptx", "xlsx", "odt", "odp", "ods", "rtf", "epub"].includes(extension)) {
    return extension;
  }
  return undefined;
}

function asToolResult(value: unknown): ToolResultLike {
  if (typeof value !== "object" || value === null) throw new Error("Provider returned an invalid tool result.");
  return value as ToolResultLike;
}

function findResource(result: ToolResultLike): ResourceContent | undefined {
  for (const item of result.content ?? []) {
    if (typeof item === "object" && item !== null && (item as { type?: unknown }).type === "resource") {
      const candidate = item as ResourceContent;
      if (typeof candidate.resource === "object" && candidate.resource !== null) return candidate;
    }
  }
  return undefined;
}

function firstText(result: ToolResultLike): string {
  for (const item of result.content ?? []) {
    if (typeof item === "object" && item !== null && (item as { type?: unknown }).type === "text") {
      const text = (item as { text?: unknown }).text;
      if (typeof text === "string") return text;
    }
  }
  return "";
}

function parseUpstreamHeading(value: string): { filename?: string; mimeType?: string; body: string } {
  const match = value.match(/^\*\*(.+?)\*\* \(([^)]+)\)\n\n([\s\S]*)$/);
  if (!match) return { body: value };
  const mimeType = match[2]?.split(",", 1)[0]?.trim();
  return {
    ...(match[1] ? { filename: match[1] } : {}),
    ...(mimeType ? { mimeType } : {}),
    body: match[3] ?? "",
  };
}

function filenameFromText(value: string): string | undefined {
  const match = value.match(/^\*\*(.+?)\*\*/);
  return match?.[1];
}

function filenameFromUri(uri?: string): string | undefined {
  if (!uri) return undefined;
  try {
    const parsed = new URL(uri);
    const name = parsed.pathname.split("/").filter(Boolean).pop();
    return name ? decodeURIComponent(name) : undefined;
  } catch {
    return undefined;
  }
}

function normalizeMime(value?: string): string {
  return (value ?? "").split(";", 1)[0]!.trim().toLowerCase();
}

function limitOutput(value: string): { text: string; truncated: boolean } {
  if (value.length <= MAX_OUTPUT_CHARS) return { text: value, truncated: false };
  return {
    text: `${value.slice(0, MAX_OUTPUT_CHARS)}\n\n[Extraction truncated at ${MAX_OUTPUT_CHARS.toLocaleString("en-US")} characters.]`,
    truncated: true,
  };
}

function warningText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  if (typeof value === "object" && value !== null) {
    const maybeMessage = (value as { message?: unknown }).message;
    if (typeof maybeMessage === "string") return maybeMessage;
  }
  return String(value ?? "");
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
