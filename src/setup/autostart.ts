/**
 * Start `unicosm helper` when you log in, using each system's own
 * mechanism: a Task Scheduler task (Windows), a LaunchAgent (macOS) or a
 * systemd user service (Linux). Setup only does this when you say yes.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { LaunchCommand } from "./assistants.js";

export const AUTOSTART_NAME = "unicosm-helper";

/**
 * The login-item command: the assistant launch command with its final `serve`
 * replaced by `helper`, keeping every argument before it
 * (`npx -y unicosm-mcp`, `cmd /c npx -y unicosm-mcp`, `node <root>/dist/cli.js`, `unicosm`).
 */
export function helperCommand(launch: LaunchCommand): LaunchCommand {
  if (launch.args.at(-1) !== "serve") {
    throw new Error(`Expected a launch command ending in "serve", got: ${[launch.command, ...launch.args].join(" ")}`);
  }
  return { command: launch.command, args: [...launch.args.slice(0, -1), "helper"], ...(launch.env ? { env: launch.env } : {}) };
}

export function launchAgentPlist(launch: LaunchCommand, logDir: string): string {
  const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.${AUTOSTART_NAME}</string>
  <key>ProgramArguments</key>
  <array>
${[launch.command, ...launch.args].map((part) => `    <string>${esc(part)}</string>`).join("\n")}
  </array>
${launch.env ? `  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(launch.env).map(([key, value]) => `    <key>${esc(key)}</key><string>${esc(value)}</string>`).join("\n")}
  </dict>
` : ""}  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>${esc(path.join(logDir, "helper.log"))}</string>
</dict>
</plist>
`;
}

export function systemdUnit(launch: LaunchCommand): string {
  const quoted = [launch.command, ...launch.args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");
  return `[Unit]
Description=Unicosm helper (connects this computer to your relay)
After=network-online.target

[Service]
${Object.entries(launch.env ?? {}).map(([key, value]) => `Environment="${key}=${value}"\n`).join("")}ExecStart=${quoted}
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;
}

/** Install the login item. Returns a sentence describing what was done. */
export function installAutostart(launch: LaunchCommand, logDir: string): string {
  const home = os.homedir();
  if (process.platform === "win32") {
    const command = [launch.command, ...launch.args].map((part) => `"${part}"`).join(" ");
    execFileSync("schtasks", ["/Create", "/F", "/SC", "ONLOGON", "/RL", "LIMITED", "/TN", AUTOSTART_NAME, "/TR", command], { stdio: "ignore" });
    return `Added the Task Scheduler task "${AUTOSTART_NAME}"; the helper starts when you log in. Remove it with: schtasks /Delete /TN ${AUTOSTART_NAME}`;
  }
  if (process.platform === "darwin") {
    const file = path.join(home, "Library", "LaunchAgents", `com.${AUTOSTART_NAME}.plist`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, launchAgentPlist(launch, logDir));
    execFileSync("launchctl", ["load", "-w", file], { stdio: "ignore" });
    return `Added ${file}; the helper starts when you log in. Remove it with: launchctl unload -w "${file}" and delete the file.`;
  }
  const file = path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "systemd", "user", `${AUTOSTART_NAME}.service`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, systemdUnit(launch));
  execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
  execFileSync("systemctl", ["--user", "enable", "--now", `${AUTOSTART_NAME}.service`], { stdio: "ignore" });
  return `Added ${file} and started it. Remove it with: systemctl --user disable --now ${AUTOSTART_NAME}`;
}
