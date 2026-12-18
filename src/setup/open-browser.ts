/** Open an http(s) address in the student's normal browser (a page served on this computer). */
import { spawn } from "node:child_process";

export function openCommand(url: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  if (!/^https?:\/\/[^\s"'&^|<>]+$/.test(url)) throw new Error("Only plain http(s) addresses can be opened.");
  if (platform === "win32") return { command: "cmd", args: ["/d", "/c", "start", "", url] };
  if (platform === "darwin") return { command: "open", args: [url] };
  return { command: "xdg-open", args: [url] };
}

export function openInBrowser(url: string): void {
  const { command, args } = openCommand(url);
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The address is printed as well, so the student can open it by hand.
  }
}
