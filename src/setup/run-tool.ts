/**
 * Run a command-line tool (npm, npx). On Windows these are .cmd shims that
 * need a shell, so the arguments are quoted into one command line there.
 */
import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";

export function quoteArg(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

export function runTool(command: string, args: string[], options: SpawnSyncOptions = {}): SpawnSyncReturns<string> {
  if (process.platform === "win32") {
    return spawnSync([command, ...args].map(quoteArg).join(" "), { ...options, shell: true, encoding: "utf8" });
  }
  return spawnSync(command, args, { ...options, encoding: "utf8" });
}
