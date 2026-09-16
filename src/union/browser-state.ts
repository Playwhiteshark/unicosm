import path from "node:path";

export function unionStorageStatePath(profileDirectory: string): string {
  return path.join(profileDirectory, "storage-state.json");
}

export function cookieAppliesToHost(cookieDomain: string, hostname: string): boolean {
  const normalized = cookieDomain.replace(/^\./, "").toLowerCase();
  const host = hostname.toLowerCase();
  return host === normalized || host.endsWith(`.${normalized}`);
}
