/**
 * Read and update the settings file (KEY=value lines). Other lines, including
 * comments, are kept. The file is readable only by its owner because it can
 * hold the relay's device token.
 */
import fs from "node:fs";
import path from "node:path";

export function parseSettings(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match) values.set(match[1]!, match[2]!.replace(/^"(.*)"$/, "$1"));
  }
  return values;
}

function quote(value: string): string {
  return /[\s#"'=]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

/** Returns the new file text: changed keys updated in place, new keys appended. */
export function mergeSettings(text: string, updates: Record<string, string | undefined>): string {
  const pending = new Map(Object.entries(updates));
  const lines = text ? text.split(/\r?\n/) : ["# study-connector settings. Written by `study-connector setup`; safe to edit.", ""];
  const out: string[] = [];
  for (const line of lines) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (match && pending.has(match[1]!)) {
      const value = pending.get(match[1]!);
      pending.delete(match[1]!);
      if (value !== undefined) out.push(`${match[1]}=${quote(value)}`);
      continue;
    }
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  for (const [key, value] of pending) if (value !== undefined) out.push(`${key}=${quote(value)}`);
  return `${out.join("\n")}\n`;
}

export function readSettingsFile(file: string): Map<string, string> {
  try {
    return parseSettings(fs.readFileSync(file, "utf8"));
  } catch {
    return new Map();
  }
}

export function updateSettingsFile(file: string, updates: Record<string, string | undefined>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  fs.writeFileSync(file, mergeSettings(before, updates), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows: the file is under the user's own profile folder.
  }
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
