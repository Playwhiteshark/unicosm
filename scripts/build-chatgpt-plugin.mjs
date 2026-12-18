#!/usr/bin/env node
/**
 * Build unicosm-chatgpt-plugin.zip: the Unicosm skill as a ChatGPT plugin.
 *
 *   node scripts/build-chatgpt-plugin.mjs [--out <file>]
 *
 * The archive holds only the skill (plugin/skills/unicosm) and a plugin.json
 * in OpenAI's portable plugin format. It bundles no MCP server: every student
 * has their own relay or Worker address, so the tools come from the custom
 * connector they add themselves (https://<their-worker>/mcp). The skill tells
 * ChatGPT how to set that up and how to use the tools once it is there.
 *
 * Codex doesn't need this file: it installs the Claude Code plugin straight
 * from this repository (`codex plugin marketplace add Playwhiteshark/unicosm`).
 *
 * The version comes from package.json. Writes build/unicosm-chatgpt-plugin.zip
 * by default; build/ is gitignored and nothing outside it is written.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The plugin.json ChatGPT reads (portable Agent Plugins format). */
export function pluginManifest(pkg) {
  return {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "unicosm",
    version: pkg.version,
    description:
      "Helps you set up and use Unicosm, a read-only connector for your own university study material: Moodle courses, deadlines, grades and files, plus optional lecture recordings, timetable, reading lists, library search and (UCL only) the Students' Union account. The tools come from your own Unicosm connector, which this skill helps you add. Not affiliated with UCL or Students' Union UCL.",
    author: { name: "Playwhiteshark", url: "https://github.com/Playwhiteshark" },
    homepage: "https://github.com/Playwhiteshark/unicosm#readme",
    repository: "https://github.com/Playwhiteshark/unicosm",
    license: "MIT",
    keywords: ["moodle", "university", "students", "study", "read-only"],
    extensions: {
      "com.openai": {
        onboardingSkill: "./skills/unicosm/SKILL.md",
        interface: {
          displayName: "Unicosm",
          shortDescription: "Your uni's Moodle, read-only",
          longDescription:
            "Unicosm lets ChatGPT read your own university material: Moodle courses, deadlines, announcements, grades and files, plus lecture recordings, your timetable, reading lists and library search. It is read-only and runs in your own free Cloudflare Worker or on your own computer. This skill walks you through setting it up and helps ChatGPT use its tools well.",
          developerName: "Playwhiteshark",
        },
      },
    },
  };
}

/** Every file of the skill folder, as [path inside the archive, absolute path]. */
export function skillFiles(skillDir) {
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const inside = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(full, inside);
      else if (entry.isFile()) files.push([inside, full]);
    }
  };
  walk(skillDir, "skills/unicosm");
  return files;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A plain ZIP (deflate, forward slashes, no directory entries) of
 * [name, contents] pairs. Timestamps are fixed so the same input gives the
 * same bytes.
 */
export function zip(entries) {
  const DOS_TIME = 0;
  const DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, contents] of entries) {
    if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) throw new Error(`Bad archive path: ${name}`);
    const data = Buffer.from(contents);
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + packed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** The archive's entries: plugin.json at the root, then the skill. */
export function archiveEntries(repoRoot = root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const entries = [["plugin.json", `${JSON.stringify(pluginManifest(pkg), null, 2)}\n`]];
  for (const [inside, full] of skillFiles(path.join(repoRoot, "plugin", "skills", "unicosm"))) {
    entries.push([inside, fs.readFileSync(full)]);
  }
  return entries;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const out = path.resolve(root, outIndex >= 0 ? args[outIndex + 1] : path.join("build", "unicosm-chatgpt-plugin.zip"));
  const entries = archiveEntries();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, zip(entries));
  console.log(`[build-chatgpt-plugin] ${entries.length} files -> ${path.relative(root, out)}`);
}
