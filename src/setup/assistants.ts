/**
 * Connecting assistants on this computer. Each assistant has its own config
 * file; setup only changes one after asking, and keeps a backup first.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SERVER_NAME = "unicosm";

export interface LaunchCommand {
  command: string;
  args: string[];
  /** Extra environment for the server, e.g. a PATH that finds node when the app was started from the Dock. */
  env?: Record<string, string>;
}

function entry(launch: LaunchCommand): Record<string, unknown> {
  return { command: launch.command, args: launch.args, ...(launch.env ? { env: launch.env } : {}) };
}

export interface AssistantTarget {
  id: "claude-desktop" | "cursor" | "codex" | "claude-code";
  label: string;
  /** Config file to edit, or undefined when the assistant has its own command. */
  file?: string;
  present: boolean;
}

function claudeDesktopConfigFile(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  if (platform === "win32") {
    // The Microsoft Store build keeps its files in a per-package folder.
    const packages = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Packages") : undefined;
    const store = packages && fs.existsSync(packages)
      ? fs.readdirSync(packages).find((name) => /^Claude_/i.test(name))
      : undefined;
    if (store) return path.join(packages!, store, "LocalCache", "Roaming", "Claude", "claude_desktop_config.json");
    return path.join(env.APPDATA ?? path.join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  }
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "Claude", "claude_desktop_config.json");
}

function onPath(command: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [command], { stdio: "ignore", timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}

export function assistantTargets(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): AssistantTarget[] {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const desktop = claudeDesktopConfigFile(env, platform, home);
  const cursor = path.join(home, ".cursor", "mcp.json");
  const codex = path.join(env.CODEX_HOME ?? path.join(home, ".codex"), "config.toml");
  return [
    { id: "claude-desktop", label: "Claude Desktop", file: desktop, present: fs.existsSync(path.dirname(desktop)) },
    { id: "claude-code", label: "Claude Code", present: onPath("claude") },
    { id: "codex", label: "Codex", file: codex, present: fs.existsSync(path.dirname(codex)) },
    { id: "cursor", label: "Cursor", file: cursor, present: fs.existsSync(path.dirname(cursor)) },
  ];
}

/** Add or replace our entry in a JSON config with an "mcpServers" object. */
export function mergeJsonConfig(text: string, launch: LaunchCommand): string {
  const parsed = text.trim() ? JSON.parse(text) as Record<string, unknown> : {};
  const servers = (parsed.mcpServers && typeof parsed.mcpServers === "object" ? parsed.mcpServers : {}) as Record<string, unknown>;
  servers[SERVER_NAME] = entry(launch);
  parsed.mcpServers = servers;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function tomlString(value: string): string {
  // Literal strings keep Windows backslashes as they are.
  return value.includes("'") ? JSON.stringify(value) : `'${value}'`;
}

/** Add our section to a Codex config.toml, replacing an earlier one. */
export function mergeCodexToml(text: string, launch: LaunchCommand): string {
  const header = `[mcp_servers.${SERVER_NAME}]`;
  const env = launch.env ? `env = { ${Object.entries(launch.env).map(([key, value]) => `${key} = ${tomlString(value)}`).join(", ")} }\n` : "";
  const section = `${header}\ncommand = ${tomlString(launch.command)}\nargs = [${launch.args.map(tomlString).join(", ")}]\n${env}`;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === header);
  if (start === -1) return `${text.replace(/\s*$/, "")}${text.trim() ? "\n\n" : ""}${section}`;
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end += 1;
  const rest = lines.slice(end).join("\n");
  return `${lines.slice(0, start).join("\n")}${start > 0 ? "\n" : ""}${section}${rest ? `\n${rest}` : ""}`;
}

export function snippets(launch: LaunchCommand): string {
  const json = JSON.stringify({ mcpServers: { [SERVER_NAME]: entry(launch) } }, null, 2);
  return [
    "Claude Desktop / Cursor (mcpServers in their JSON config):",
    json,
    "",
    "Codex (~/.codex/config.toml):",
    mergeCodexToml("", launch).trim(),
    "",
    "Claude Code:",
    `claude mcp add --scope user ${[...envFlags(launch), SERVER_NAME, "--", launch.command, ...launch.args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ")}`,
  ].join("\n");
}

function envFlags(launch: LaunchCommand): string[] {
  return Object.entries(launch.env ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
}

function backup(file: string): void {
  if (!fs.existsSync(file)) return;
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  fs.copyFileSync(file, `${file}.bak-${stamp}`);
}

/** Apply our entry to one assistant. Returns a sentence describing what happened. */
export function connectAssistant(target: AssistantTarget, launch: LaunchCommand): string {
  if (target.id === "claude-code") return connectClaudeCode(launch);
  const file = target.file!;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  backup(file);
  const after = target.id === "codex" ? mergeCodexToml(before, launch) : mergeJsonConfig(before, launch);
  fs.writeFileSync(file, after);
  return `${target.label}: added "${SERVER_NAME}" to ${file}${before ? " (backup saved next to it)" : ""}. Restart ${target.label} to load it.`;
}

/** Claude Code has its own command; replace any earlier entry. */
export function connectClaudeCode(launch: LaunchCommand): string {
  // On Windows `claude` is a .cmd shim, which needs a shell to start.
  const run = (args: string[]) => execFileSync("claude", args.map((arg) => (process.platform === "win32" && /\s/.test(arg) ? `"${arg}"` : arg)), {
    stdio: "ignore",
    timeout: 30_000,
    shell: process.platform === "win32",
  });
  try {
    run(["mcp", "remove", "--scope", "user", SERVER_NAME]);
  } catch {
    // Not added before.
  }
  run(["mcp", "add", "--scope", "user", ...envFlags(launch), SERVER_NAME, "--", launch.command, ...launch.args]);
  return `Claude Code: added "${SERVER_NAME}" for your user. Start a new Claude Code session to load it.`;
}
