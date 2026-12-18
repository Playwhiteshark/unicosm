import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { describeBrowser, installedBrowsers, launchTarget, preferenceOrder, resolveBrowser } from "../src/browser/select.js";
import { connectorChildEnv } from "../src/chatgpt/production-mcp-session.js";
import { PRODUCTION_TOOL_NAMES } from "../src/chatgpt/production-tool-policy.js";
import { configuredMode } from "../src/modes/index.js";
import { applyLegacySettingNames, userDataDir } from "../src/paths.js";
import { mergeCodexToml, mergeJsonConfig, snippets } from "../src/setup/assistants.js";
import { helperCommand, launchAgentPlist, systemdUnit } from "../src/setup/autostart.js";
import { localWranglerConfig, parseKvId, parseWorkerUrl, stripJsonComments } from "../src/setup/relay.js";
import { quoteArg } from "../src/setup/run-tool.js";
import { mergeSettings, parseSettings, updateSettingsFile } from "../src/setup/settings-file.js";
import { launchCommand, supportedModules } from "../src/setup/wizard.js";
import { listProfiles, loadProfile, profileIdFor, validateProfile } from "../src/profiles.js";

const norm = (file: string) => file.replace(/\\/g, "/");
const onlyThese = (...files: string[]) => (file: string) => files.some((wanted) => norm(file).endsWith(wanted));

test("browser detection prefers each system's usual browser and finds Brave by path", () => {
  const windows = installedBrowsers({
    platform: "win32",
    env: { PROGRAMFILES: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" },
    exists: onlyThese("Google/Chrome/Application/chrome.exe", "BraveSoftware/Brave-Browser/Application/brave.exe"),
  });
  assert.deepEqual(windows.map((browser) => browser.name), ["chrome", "brave"]);

  const mac = installedBrowsers({ platform: "darwin", env: { HOME: "/Users/a" }, exists: onlyThese("Brave Browser.app/Contents/MacOS/Brave Browser") });
  assert.deepEqual(mac.map((browser) => browser.name), ["brave"]);

  const linux = installedBrowsers({
    platform: "linux",
    env: { HOME: "/home/a" },
    exists: () => false,
    which: (command) => (command === "chromium" ? "/usr/bin/chromium" : undefined),
  });
  assert.deepEqual(linux, [{ name: "chromium", executablePath: "/usr/bin/chromium" }]);
  assert.deepEqual(preferenceOrder("win32").slice(0, 2), ["edge", "chrome"]);
});

test("resolveBrowser keeps Edge/Chrome as channels, Brave as its path, and never installs anything", () => {
  const braveOnly = {
    platform: "win32" as const,
    env: { PROGRAMFILES: "C:\\Program Files" },
    exists: onlyThese("brave.exe"),
  };
  assert.match(norm(resolveBrowser("auto", braveOnly)), /Brave-Browser\/Application\/brave\.exe$/);
  assert.match(norm(resolveBrowser("brave", braveOnly)), /brave\.exe$/);
  assert.equal(resolveBrowser("edge", braveOnly), "msedge");
  assert.equal(resolveBrowser("chrome", braveOnly), "chrome");
  assert.equal(resolveBrowser(undefined, { ...braveOnly, exists: () => false }), "chromium");
  assert.equal(resolveBrowser("brave", { ...braveOnly, exists: () => false }), "brave");
  assert.throws(() => launchTarget("brave"), /Brave is not installed/);
  assert.throws(() => launchTarget(path.join(os.tmpdir(), "no-such-browser.exe")), /No browser at/);
  assert.deepEqual(launchTarget("msedge"), { channel: "msedge" });
  assert.equal(describeBrowser("msedge"), "Microsoft Edge");
  assert.match(describeBrowser("C:\\B\\BraveSoftware\\brave.exe"), /^Brave/);
});

test("per-user settings folder follows each system's convention", () => {
  assert.equal(norm(userDataDir({ APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "win32")), "C:/Users/a/AppData/Roaming/unicosm");
  assert.equal(norm(userDataDir({ HOME: "/Users/a" }, "darwin")), "/Users/a/Library/Application Support/unicosm");
  assert.equal(norm(userDataDir({ HOME: "/home/a" }, "linux")), "/home/a/.local/share/unicosm");
  assert.equal(norm(userDataDir({ HOME: "/home/a", XDG_DATA_HOME: "/data/x" }, "linux")), "/data/x/unicosm");
});

test("settings file keeps comments, updates in place and appends new keys", () => {
  const before = "# mine\nUCL_MOODLE_URL=https://old\n\nKEEP=1\n";
  const after = mergeSettings(before, { UCL_MOODLE_URL: "https://moodle.example.ac.uk", MOODLE_TIMEZONE: "Europe/Paris", KEEP: undefined });
  assert.equal(after, "# mine\nUCL_MOODLE_URL=https://moodle.example.ac.uk\nMOODLE_TIMEZONE=Europe/Paris\n");
  assert.equal(parseSettings(mergeSettings("", { A: "has space" })).get("A"), "has space");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-"));
  try {
    const file = path.join(dir, "nested", "settings.env");
    updateSettingsFile(file, { UNICOSM_TEST_VALUE: "1" });
    assert.equal(parseSettings(fs.readFileSync(file, "utf8")).get("UNICOSM_TEST_VALUE"), "1");
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    delete process.env.UNICOSM_TEST_VALUE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("assistant configs gain our entry without losing theirs", () => {
  const launch = { command: "C:\\Program Files\\nodejs\\node.exe", args: ["C:\\x\\dist\\cli.js", "serve"] };
  const json = JSON.parse(mergeJsonConfig('{"mcpServers":{"other":{"command":"x"}},"theme":"dark"}', launch));
  assert.deepEqual(Object.keys(json.mcpServers), ["other", "unicosm"]);
  assert.equal(json.theme, "dark");

  const toml = mergeCodexToml('model = "x"\n\n[mcp_servers.unicosm]\ncommand = "old"\n\n[other]\na = 1\n', launch);
  assert.equal((toml.match(/\[mcp_servers\.unicosm\]/g) ?? []).length, 1);
  assert.match(toml, /command = 'C:\\Program Files\\nodejs\\node\.exe'/);
  assert.match(toml, /\[other\]\na = 1/);
  assert.match(toml, /^model = "x"/);
  assert.match(snippets(launch), /claude mcp add --scope user unicosm -- "C:\\Program Files\\nodejs\\node\.exe"/);
});

test("relay setup helpers read Wrangler's output and keep the template's settings", () => {
  const template = '{\n  // comment\n  "name": "x", "url": "https://a//b", /* block */ "kv_namespaces": [{"binding":"OAUTH_KV","id":"owner"}],\n  "vars": {"DEV_ACCOUNT_ID": "local_account"}\n}';
  assert.equal(JSON.parse(stripJsonComments(template)).url, "https://a//b");
  const local = JSON.parse(localWranglerConfig(template, "my-relay", "a".repeat(32)));
  assert.equal(local.name, "my-relay");
  assert.equal(local.kv_namespaces[0].id, "a".repeat(32));
  assert.equal(local.vars.DEV_ACCOUNT_ID, "local_account");
  assert.equal(parseKvId('{ "binding": "x", "id": "0123456789abcdef0123456789abcdef" }'), "0123456789abcdef0123456789abcdef");
  assert.equal(parseWorkerUrl("Deployed my-relay\n  https://my-relay.someone.workers.dev\n"), "https://my-relay.someone.workers.dev");
});

test("login items run the helper", () => {
  const launch = { command: "/usr/bin/node", args: ["/opt/sc/dist/cli.js", "helper"] };
  assert.match(systemdUnit(launch), /ExecStart=\/usr\/bin\/node \/opt\/sc\/dist\/cli\.js helper/);
  assert.match(launchAgentPlist(launch, "/tmp"), /<string>helper<\/string>/);
  assert.equal(quoteArg("a b"), '"a b"');
  assert.equal(quoteArg("plain"), "plain");
});

test("run mode and module defaults", () => {
  assert.equal(configuredMode({}), "local");
  assert.equal(configuredMode({ UNICOSM_MODE: "Helper" }), "helper");
  // A 0.4.x setup that chose the retired server mode now means the helper.
  assert.equal(configuredMode({ UNICOSM_MODE: "server" }), "helper");
  assert.throws(() => configuredMode({ UNICOSM_MODE: "cloud" }), /must be one of/);
  assert.deepEqual(supportedModules(loadProfile("ucl")), ["recordings", "union", "readinglists", "library", "discovery", "timetable", "studyspaces"]);
  assert.deepEqual(supportedModules({ name: "X", moodleUrl: "https://moodle.example.ac.uk" }), ["recordings", "timetable"]);
});

test("setup offers study spaces only for a LibCal profile and the library only for a catalogue profile", () => {
  const base = { name: "X", moodleUrl: "https://moodle.example.ac.uk" };
  const libcalOnly = {
    ...base,
    studySpaces: { type: "libcal" as const, baseUrl: "https://calendars.example.edu", locations: [{ lid: 1, name: "Main Library", groups: [{ gid: 2, name: "Group Study" }] }] },
  };
  assert.deepEqual(supportedModules(libcalOnly), ["recordings", "timetable", "studyspaces"]);
  const catalogueOnly = { ...base, library: { baseUrl: "https://example.primo.exlibrisgroup.com/primaws/rest/pub", vid: "44EX_INST:EX", institutionName: "Example" } };
  assert.deepEqual(supportedModules(catalogueOnly), ["recordings", "library", "timetable"]);
  assert.deepEqual(supportedModules({ ...base, unionUrl: "https://union.example.org" }), ["recordings", "union", "timetable"]);
  assert.deepEqual(supportedModules({ ...base, readingListsUrl: "https://example.rl.talis.com" }), ["recordings", "readinglists", "timetable"]);
  assert.deepEqual(supportedModules({ ...base, discoveryUrl: "https://discovery.example.ac.uk" }), ["recordings", "discovery", "timetable"]);
});

test("the helper passes connector settings to the connector but not the relay's secrets", () => {
  const env = connectorChildEnv({
    UNICOSM_HOME: "/data",
    UCL_MOODLE_BROWSER_HEADLESS: "0",
    MOODLE_TIMEZONE: "Europe/London",
    UCL_RELAY_DEVICE_TOKEN: "secret",
    UCL_RUNTIME_TOKEN: "secret",
    UNRELATED_SECRET: "x",
  });
  assert.equal(env.UNICOSM_HOME, "/data");
  assert.equal(env.UCL_MOODLE_BROWSER_HEADLESS, "0");
  assert.equal(env.MOODLE_TIMEZONE, "Europe/London");
  assert.equal(env.UCL_RELAY_DEVICE_TOKEN, undefined);
  assert.equal(env.UCL_RUNTIME_TOKEN, undefined);
  assert.equal(env.UNRELATED_SECRET, undefined);
});

test("settings from before the rename keep working", () => {
  const onlyLegacy = (file: string) => norm(file).endsWith("/study-connector");
  assert.equal(norm(userDataDir({ APPDATA: "C:\\R" }, "win32", onlyLegacy)), "C:/R/study-connector");
  assert.equal(norm(userDataDir({ APPDATA: "C:\\R" }, "win32", () => true)), "C:/R/unicosm");
  assert.equal(norm(userDataDir({ APPDATA: "C:\\R" }, "win32", () => false)), "C:/R/unicosm");
  const env: NodeJS.ProcessEnv = { STUDY_CONNECTOR_BROWSER: "brave", STUDY_CONNECTOR_MODE: "helper", UNICOSM_MODE: "local" };
  applyLegacySettingNames(env);
  assert.equal(env.UNICOSM_BROWSER, "brave");
  assert.equal(env.UNICOSM_MODE, "local");
});

test("university profiles: UCL is built in, others are data", () => {
  const ucl = loadProfile("ucl");
  assert.equal(ucl.moodleUrl, "https://moodle.ucl.ac.uk");
  assert.ok(listProfiles().some((entry) => entry.id === "ucl" && entry.builtIn));
  assert.equal(profileIdFor("King's College London"), "kings-college-london");
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "http://insecure" }, "x"), /https/);
  assert.throws(() => validateProfile({ name: "X", moodleUrl: "https://m", library: { baseUrl: "https://p" } }, "x"), /library\.vid/);
  assert.throws(() => loadProfile("no-such-university"), /was not found/);
});

test("setup points assistants at npx when it runs from the npx cache", () => {
  const npxRoot = path.join("home", ".npm", "_npx", "abc123", "node_modules", "unicosm-mcp");
  const none = () => false;
  const cached = launchCommand(npxRoot, "linux", "1.2.3", "/usr/bin/node", none);
  assert.equal(cached.command, "npx");
  assert.deepEqual(cached.args, ["-y", "unicosm-mcp@1.2.3", "serve"], "pinned, so npx can't keep starting an older cached copy");
  assert.deepEqual(launchCommand(npxRoot, "linux", undefined, "/usr/bin/node", none).args, ["-y", "unicosm-mcp@latest", "serve"], "no readable package.json: latest");
  // A Dock-launched app on a Mac has no Homebrew or nvm folder on its PATH: npx by full path, and a PATH with node's folder.
  const mac = launchCommand(npxRoot, "darwin", "1.2.3", "/Users/a/.nvm/versions/node/v24.1.0/bin/node", (file) => file === "/Users/a/.nvm/versions/node/v24.1.0/bin/npx");
  assert.equal(mac.command, "/Users/a/.nvm/versions/node/v24.1.0/bin/npx");
  assert.ok(mac.env?.PATH?.startsWith("/Users/a/.nvm/versions/node/v24.1.0/bin:"));
  assert.match(mac.env?.PATH ?? "", /:\/opt\/homebrew\/bin:/);
  assert.equal(launchCommand(npxRoot, "win32", "1.2.3").env, undefined, "Windows apps get the full PATH");
  const merged = JSON.parse(mergeJsonConfig("{}", mac)).mcpServers.unicosm;
  assert.deepEqual(merged.env, mac.env, "the PATH reaches Claude Desktop's config");
  assert.match(mergeCodexToml("", mac), /^env = \{ PATH = '\/Users\/a\/\.nvm/m);
  const clone = launchCommand(path.join("home", "code", "unicosm"));
  assert.equal(clone.command, process.execPath);
  assert.equal(clone.args.at(-1), "serve");
});

test("the login item runs the same launch command with helper in place of serve", () => {
  const npxRoot = path.join("home", ".npm", "_npx", "abc123", "node_modules", "unicosm-mcp");
  const line = (launch: { command: string; args: string[] }) => [launch.command, ...launch.args].join(" ");

  // npx, Windows and macOS/Linux.
  assert.equal(line(helperCommand(launchCommand(npxRoot, "win32", "1.2.3"))), "cmd /c npx -y unicosm-mcp@1.2.3 helper");
  assert.equal(line(helperCommand(launchCommand(npxRoot, "darwin", "1.2.3", "/usr/local/bin/node", () => false))), "npx -y unicosm-mcp@1.2.3 helper");
  assert.equal(line(helperCommand(launchCommand(npxRoot, "linux", "1.2.3", "/usr/bin/node", () => false))), "npx -y unicosm-mcp@1.2.3 helper");

  // A clone or a global install: node <root>/dist/cli.js, on every platform.
  for (const platform of ["win32", "darwin", "linux"] as const) {
    for (const root of [path.join("home", "code", "unicosm"), path.join("usr", "lib", "node_modules", "unicosm-mcp")]) {
      const helper = helperCommand(launchCommand(root, platform));
      assert.equal(helper.command, process.execPath);
      assert.deepEqual(helper.args, [path.join(root, "dist", "cli.js"), "helper"]);
    }
  }

  // A global `unicosm` binary, and any extra arguments before serve, are kept.
  assert.deepEqual(helperCommand({ command: "unicosm", args: ["serve"] }), { command: "unicosm", args: ["helper"] });
  assert.deepEqual(
    helperCommand({ command: "C:\\Program Files\\nodejs\\node.exe", args: ["--no-warnings", "C:\\u\\dist\\cli.js", "serve"] }),
    { command: "C:\\Program Files\\nodejs\\node.exe", args: ["--no-warnings", "C:\\u\\dist\\cli.js", "helper"] },
  );
  assert.throws(() => helperCommand({ command: "npx", args: ["-y", "unicosm-mcp"] }), /ending in "serve"/);
  assert.match(systemdUnit(helperCommand(launchCommand(npxRoot, "linux", "1.2.3", "/usr/bin/node", () => false))), /^ExecStart=npx -y unicosm-mcp@1\.2\.3 helper$/m);
});

test("every place that names the release version agrees with package.json", () => {
  const read = (file: string) => JSON.parse(fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
  const version = read("package.json").version as string;
  assert.equal(read("relay-worker/package.json").version, version, "relay-worker/package.json");
  assert.equal(read("mcpb/manifest.json").version, version, "mcpb/manifest.json");
  assert.equal(read("plugin/.claude-plugin/plugin.json").version, version, "plugin.json");
  assert.deepEqual(read("plugin/.mcp.json").mcpServers.unicosm.args, ["-y", `unicosm-mcp@${version}`, "serve"], "plugin/.mcp.json pins this release");
});

test("the Claude Desktop installer has the setup tools, the release attaches it, and the relay never offers them", () => {
  const root = path.join(import.meta.dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "mcpb", "manifest.json"), "utf8"));
  assert.equal(manifest.server.mcp_config.env.UNICOSM_SETUP_TOOLS, "1");
  // Claude Desktop's built-in Node.js only runs `node <script>`.
  assert.equal(manifest.server.mcp_config.command, "node");
  const names = manifest.tools.map((tool: { name: string }) => tool.name);
  for (const name of ["setup_check", "setup_save", "setup_sign_in"]) {
    assert.ok(names.includes(name), name);
    assert.ok(!(PRODUCTION_TOOL_NAMES as readonly string[]).includes(name), `${name} stays off the relay`);
  }
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "release-assets.yml"), "utf8");
  assert.match(workflow, /gh release upload "\$TAG" build\/unicosm\.mcpb/);
  assert.match(fs.readFileSync(path.join(root, "README.md"), "utf8"), /releases\/latest\/download\/unicosm\.mcpb/);
});

test("the npm workflow publishes only from this repository, with trusted publishing and no stored token", () => {
  const workflow = fs.readFileSync(path.join(import.meta.dirname, "..", ".github", "workflows", "publish-npm.yml"), "utf8");
  assert.match(workflow, /^\s+if: github\.repository == 'Playwhiteshark\/unicosm'$/m, "never runs in a fork or a Deploy-button copy");
  assert.match(workflow, /^\s+id-token: write$/m, "npm trusted publishing needs the GitHub Actions identity token");
  assert.doesNotMatch(workflow, /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN/, "no npm token");
  assert.match(workflow, /ref: refs\/tags\/\$\{\{ env\.TAG \}\}/, "publishes the release's tagged code");
});

test("both Wrangler configs delete the retired EgressTunnel and keep the same Durable Objects", () => {
  const read = (file: string) => JSON.parse(stripJsonComments(fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8"))) as {
    durable_objects: { bindings: Array<{ name: string; class_name: string }> };
    exports: Record<string, { type: string; state?: string; storage?: string }>;
    migrations?: unknown;
  };
  const root = read("wrangler.jsonc");
  const relay = read("relay-worker/wrangler.jsonc");
  for (const config of [root, relay]) {
    assert.equal(config.migrations, undefined);
    assert.deepEqual(config.exports.EgressTunnel, { type: "durable-object", state: "deleted" });
    assert.ok(!config.durable_objects.bindings.some((binding) => binding.class_name === "EgressTunnel"));
    for (const binding of config.durable_objects.bindings) assert.equal(config.exports[binding.class_name]?.storage, "sqlite", binding.class_name);
  }
  assert.deepEqual(root.durable_objects.bindings, relay.durable_objects.bindings);
  assert.deepEqual(root.exports, relay.exports);
});
