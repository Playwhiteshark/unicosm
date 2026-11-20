const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

export const PI_HTTP_BODY_LIMIT = 64 * 1024;

export type PiHttpRequestInput = {
  method: "GET" | "POST";
  pathAndQuery: string;
  authorization?: string;
  /** The Pi shutdown server reads its token from this header. */
  shutdownToken?: string;
  contentType?: string;
  body?: Uint8Array;
};

export type ParsedPiHttpResponse = {
  status: number;
  contentType: string | null;
  body: Uint8Array;
};

export function piShortcutPathAllowed(pathname: string): boolean {
  return /^\/(shutdown|delay)(\/[a-z-]+)?$/.test(pathname);
}

export function buildPiHttpRequest(input: PiHttpRequestInput): Uint8Array {
  if (!piShortcutPathAllowed(input.pathAndQuery.split("?", 1)[0] ?? "")) {
    throw new Error("Pi shortcut path is not allowed.");
  }
  assertHeaderValue(input.authorization, "Authorization");
  assertHeaderValue(input.shutdownToken, "X-Shutdown-Token");
  assertHeaderValue(input.contentType, "Content-Type");

  const body = input.body ?? new Uint8Array();
  if (body.byteLength > PI_HTTP_BODY_LIMIT) throw new Error("Pi request body exceeds 64 KiB.");

  const lines = [
    `${input.method} ${input.pathAndQuery} HTTP/1.1`,
    "Host: 127.0.0.1",
    "Connection: close",
  ];
  if (input.authorization) lines.push(`Authorization: ${input.authorization}`);
  if (input.shutdownToken) lines.push(`X-Shutdown-Token: ${input.shutdownToken}`);
  if (input.contentType) lines.push(`Content-Type: ${input.contentType}`);
  if (body.byteLength > 0 || input.method === "POST") lines.push(`Content-Length: ${body.byteLength}`);
  const head = UTF8_ENCODER.encode(`${lines.join("\r\n")}\r\n\r\n`);
  const request = new Uint8Array(head.byteLength + body.byteLength);
  request.set(head);
  request.set(body, head.byteLength);
  return request;
}

export function parsePiHttpResponse(raw: Uint8Array): ParsedPiHttpResponse {
  const headerEnd = findHeaderEnd(raw);
  if (headerEnd < 0) throw new Error("Pi response has no complete HTTP header block.");
  const headerText = UTF8_DECODER.decode(raw.subarray(0, headerEnd));
  const lines = headerText.split("\r\n");
  const statusLine = lines.shift() ?? "";
  const statusMatch = /^HTTP\/1\.[01] ([1-5][0-9]{2})(?: |$)/.exec(statusLine);
  if (!statusMatch) throw new Error("Pi response has an invalid HTTP status line.");

  const headers = new Map<string, string>();
  for (const line of lines) {
    const separator = line.indexOf(":");
    if (separator <= 0) throw new Error("Pi response has an invalid HTTP header.");
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (!headers.has(name)) headers.set(name, value);
  }
  const transferEncoding = headers.get("transfer-encoding")?.toLowerCase();
  if (transferEncoding?.split(",").some((value) => value.trim() === "chunked")) {
    throw new Error("Chunked Pi responses are not supported.");
  }

  const availableBody = raw.subarray(headerEnd + 4);
  const contentLengthText = headers.get("content-length");
  let body: Uint8Array;
  if (contentLengthText !== undefined) {
    if (!/^(0|[1-9][0-9]*)$/.test(contentLengthText)) {
      throw new Error("Pi response has an invalid Content-Length.");
    }
    const contentLength = Number(contentLengthText);
    if (!Number.isSafeInteger(contentLength) || contentLength > PI_HTTP_BODY_LIMIT) {
      throw new Error("Pi response body exceeds 64 KiB.");
    }
    if (availableBody.byteLength < contentLength) throw new Error("Pi response body is truncated.");
    body = availableBody.slice(0, contentLength);
  } else {
    if (availableBody.byteLength > PI_HTTP_BODY_LIMIT) throw new Error("Pi response body exceeds 64 KiB.");
    body = availableBody.slice();
  }

  return {
    status: Number(statusMatch[1]),
    contentType: headers.get("content-type") ?? null,
    body,
  };
}

function findHeaderEnd(raw: Uint8Array): number {
  for (let index = 0; index <= raw.byteLength - 4; index += 1) {
    if (raw[index] === 13 && raw[index + 1] === 10 && raw[index + 2] === 13 && raw[index + 3] === 10) {
      return index;
    }
  }
  return -1;
}

function assertHeaderValue(value: string | undefined, name: string): void {
  if (value?.includes("\r") || value?.includes("\n")) throw new Error(`${name} contains a line break.`);
}
