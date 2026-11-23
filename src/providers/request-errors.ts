const SENSITIVE_PARAMETER = /\b(authorization|token|sesskey|signature|key)=([^\s&#]+)/gi;

/**
 * Preserve the useful network error/cause chain while keeping credential-like
 * URL parameters out of provider results.
 */
export function describeRequestError(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;

  for (let depth = 0; depth < 5 && current !== undefined && current !== null && !seen.has(current); depth += 1) {
    seen.add(current);
    const message = current instanceof Error ? current.message : String(current);
    const code = errorCode(current);
    const part = sanitizeRequestErrorText(`${code ? `${code}: ` : ""}${message}`);
    if (part && !parts.includes(part)) parts.push(part);
    current = errorCause(current);
  }

  return parts.join("; caused by ") || "Unknown request failure";
}

export function sanitizeRequestErrorText(value: string): string {
  return value
    .replace(/https?:\/\/[^\s"'<>]+/gi, (raw) => redactUrl(raw))
    .replace(SENSITIVE_PARAMETER, "$1=[redacted]");
}

function redactUrl(raw: string): string {
  try {
    const url = new URL(raw.replace(/[),.;]+$/, ""));
    const suffix = url.search || url.hash ? "?[redacted]" : "";
    return `${url.origin}${url.pathname}${suffix}`;
  } catch {
    return "[request URL redacted]";
  }
}

function errorCode(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("code" in value)) return undefined;
  const code = (value as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_-]{2,64}$/i.test(code) ? code : undefined;
}

function errorCause(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("cause" in value)) return undefined;
  return (value as { cause?: unknown }).cause;
}
