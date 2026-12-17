import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import zlib from "node:zlib";

import { archiveEntries, pluginManifest, zip } from "../scripts/build-chatgpt-plugin.mjs";

type Entry = [string, string | Buffer];

/** Read a ZIP back through its central directory (enough for the files zip() writes). */
function unzip(archive: Buffer): Map<string, Buffer> {
  const end = archive.length - 22;
  assert.equal(archive.readUInt32LE(end), 0x06054b50);
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    assert.equal(archive.readUInt32LE(at), 0x02014b50);
    const packedSize = archive.readUInt32LE(at + 20);
    const size = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const localOffset = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const dataStart = localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
    const data = zlib.inflateRawSync(archive.subarray(dataStart, dataStart + packedSize));
    assert.equal(data.length, size);
    files.set(name, data);
    at += 46 + nameLength;
  }
  return files;
}

test("the ChatGPT plugin archive holds plugin.json and the whole skill, and nothing else", () => {
  const entries: Entry[] = archiveEntries();
  const names = entries.map(([name]) => name);
  assert.equal(names[0], "plugin.json");
  assert.ok(names.includes("skills/unicosm/SKILL.md"));
  assert.ok(names.includes("skills/unicosm/references/setup.md"));
  assert.ok(names.every((name) => name === "plugin.json" || name.startsWith("skills/unicosm/")));
  assert.ok(!names.some((name) => /mcp\.json$|\.mcpb$|marketplace\.json$|hooks/.test(name)), "skill only: no MCP server, hooks or marketplace file");

  const files = unzip(zip(entries));
  assert.deepEqual([...files.keys()], names);
  const skillOnDisk = fs.readFileSync("plugin/skills/unicosm/SKILL.md");
  assert.ok(files.get("skills/unicosm/SKILL.md")!.equals(skillOnDisk));
});

test("plugin.json follows the portable format and the package version", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const manifest = pluginManifest(pkg);
  assert.equal(manifest.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.match(manifest.name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
  assert.equal(manifest.version, pkg.version);
  assert.ok(manifest.description.length <= 1024);
  const openai = manifest.extensions["com.openai"];
  assert.equal(openai.onboardingSkill, "./skills/unicosm/SKILL.md");
  assert.ok(openai.interface.displayName.length <= 30);
  assert.ok(openai.interface.shortDescription.length <= 30);
});

test("the skill's front matter fits ChatGPT's limits", () => {
  const skill = fs.readFileSync("plugin/skills/unicosm/SKILL.md", "utf8");
  const front = /^---\n([\s\S]*?)\n---/.exec(skill.replace(/\r\n/g, "\n"))?.[1] ?? "";
  const name = /^name:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? "";
  const description = /^description:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? "";
  assert.equal(name, "unicosm");
  assert.ok(description.length > 0 && description.length <= 1024, `description is ${description.length} characters`);
  assert.ok(`unicosm:${name}`.length <= 64);
});

test("zip() refuses paths that would escape the archive", () => {
  assert.throws(() => zip([["../x", "a"]]));
  assert.throws(() => zip([["/x", "a"]]));
  assert.throws(() => zip([["a\\b", "a"]]));
});
