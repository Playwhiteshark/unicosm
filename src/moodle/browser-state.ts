import path from "node:path";

export const MOODLE_BROWSER_STORAGE_STATE_FILENAME = "moodle-browser-storage-state.json";

export function browserStorageStatePath(profileDirectory: string): string {
  return path.join(path.dirname(profileDirectory), MOODLE_BROWSER_STORAGE_STATE_FILENAME);
}

export function cookieAppliesToHost(cookieDomain: string, hostname: string): boolean {
  const normalized = cookieDomain.replace(/^\./, "").toLowerCase();
  const target = hostname.toLowerCase();
  return target === normalized || target.endsWith(`.${normalized}`);
}
