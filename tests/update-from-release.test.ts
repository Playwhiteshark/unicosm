import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// @ts-expect-error: a plain .mjs script without type declarations.
import { main, mergeWranglerConfig, parseJsonc } from "../scripts/update-from-release.mjs";

test("parseJsonc reads comments and trailing commas but leaves strings alone", () => {
  const text = `// header
  {
    "url": "https://example.edu/a//b", /* block */
    "s": "quote \\" and // not a comment",
    "list": [1, 2,],
  }`;
  assert.deepEqual(parseJsonc(text), { url: "https://example.edu/a//b", s: "quote \" and // not a comment", list: [1, 2] });
});

test("mergeWranglerConfig keeps the copy's deployment settings and takes the release's bindings", () => {
  const copy = {
    name: "my-unicosm",
    account_id: "acct",
    workers_dev: true,
    kv_namespaces: [{ binding: "OAUTH_KV", id: "kv-1" }],
    exports: { Old: { type: "durable-object", storage: "sqlite" } },
    vars: { DEV_ACCOUNT_ID: "local_account", UNICOSM_PROFILE: "my-uni" },
    compatibility_date: "2026-01-01",
  };
  const release = {
    name: "unicosm",
    kv_namespaces: [{ binding: "OAUTH_KV" }, { binding: "NEW_KV" }],
    exports: { Old: { type: "durable-object", state: "deleted" }, New: { type: "durable-object", storage: "sqlite" } },
    vars: { DEV_ACCOUNT_ID: "local_account", NEW_SETTING: "x" },
    compatibility_date: "2026-09-13",
  };
  const merged = mergeWranglerConfig(copy, release);
  assert.equal(merged.name, "my-unicosm");
  assert.equal(merged.account_id, "acct");
  assert.equal(merged.workers_dev, true);
  assert.deepEqual(merged.kv_namespaces, [{ binding: "OAUTH_KV", id: "kv-1" }, { binding: "NEW_KV" }]);
  assert.deepEqual(merged.exports, release.exports);
  assert.deepEqual(merged.vars, { DEV_ACCOUNT_ID: "local_account", NEW_SETTING: "x", UNICOSM_PROFILE: "my-uni" });
  assert.equal(merged.compatibility_date, "2026-09-13");
  assert.equal(release.kv_namespaces[0]!.hasOwnProperty("id"), false, "the release object is not changed");
});

function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function write(dir: string, files: Record<string, string>) {
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
}

test("updating a copy brings the release in, removes deleted files and keeps the copy's Worker name and workflows", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unicosm-update-"));
  const upstream = path.join(root, "upstream");
  const copy = path.join(root, "copy");
  const saved = { cwd: process.cwd(), git: process.env.UNICOSM_UPSTREAM_GIT, log: console.log };
  try {
    fs.mkdirSync(upstream);
    sh(upstream, "init", "--quiet", "-b", "main");
    sh(upstream, "config", "user.email", "test@example.invalid");
    sh(upstream, "config", "user.name", "Test");
    const v1 = {
      "package.json": JSON.stringify({ version: "0.1.0" }),
      "wrangler.jsonc": `// release config\n{ "name": "unicosm", "kv_namespaces": [{ "binding": "OAUTH_KV" }], }\n`,
      "kept.txt": "one",
      "removed.txt": "bye",
      ".github/workflows/ci.yml": "v1",
    };
    write(upstream, v1);
    sh(upstream, "add", "-A");
    sh(upstream, "commit", "--quiet", "-m", "v1");
    sh(upstream, "tag", "v0.1.0");
    fs.rmSync(path.join(upstream, "removed.txt"));
    write(upstream, {
      "package.json": JSON.stringify({ version: "0.2.0" }),
      "wrangler.jsonc": `{ "name": "unicosm", "kv_namespaces": [{ "binding": "OAUTH_KV" }], "vars": { "NEW": "1" } }\n`,
      "kept.txt": "two",
      "added.txt": "new",
      ".github/workflows/ci.yml": "v2",
    });
    sh(upstream, "add", "-A");
    sh(upstream, "commit", "--quiet", "-m", "v2");
    sh(upstream, "tag", "v0.2.0");

    // The copy: v1's files, a new history, and the Worker name the student chose.
    fs.mkdirSync(copy);
    sh(copy, "init", "--quiet", "-b", "main");
    sh(copy, "config", "user.email", "test@example.invalid");
    sh(copy, "config", "user.name", "Test");
    write(copy, { ...v1, "wrangler.jsonc": `{ "name": "my-unicosm", "kv_namespaces": [{ "binding": "OAUTH_KV", "id": "kv-1" }] }\n` });
    sh(copy, "add", "-A");
    sh(copy, "commit", "--quiet", "-m", "initial");

    process.env.UNICOSM_UPSTREAM_GIT = upstream;
    process.chdir(copy);
    const lines: string[] = [];
    console.log = (line: string) => lines.push(line);
    const result = await main(["v0.2.0"]);
    console.log = saved.log;

    assert.deepEqual(result, { updated: true, target: "v0.2.0" });
    assert.equal(JSON.parse(fs.readFileSync("package.json", "utf8")).version, "0.2.0");
    assert.equal(fs.readFileSync("kept.txt", "utf8"), "two");
    assert.equal(fs.readFileSync("added.txt", "utf8"), "new");
    assert.equal(fs.existsSync("removed.txt"), false);
    assert.equal(fs.readFileSync(".github/workflows/ci.yml", "utf8"), "v1", "workflow files are left alone");
    assert.ok(lines.some((line) => line.includes(".github/workflows")), "and the student is told about them");
    const wrangler = parseJsonc(fs.readFileSync("wrangler.jsonc", "utf8"));
    assert.equal(wrangler.name, "my-unicosm");
    assert.deepEqual(wrangler.kv_namespaces, [{ binding: "OAUTH_KV", id: "kv-1" }]);
    assert.deepEqual(wrangler.vars, { NEW: "1" });

    // A second run finds nothing to do.
    console.log = () => {};
    assert.deepEqual(await main(["v0.2.0"]), { updated: false, target: "v0.2.0" });
    await assert.rejects(() => main(["not-a-tag"]), /not a release tag/);
    await assert.rejects(() => main(["v9.9.9"]), /wasn't found/);
  } finally {
    console.log = saved.log;
    process.chdir(saved.cwd);
    if (saved.git === undefined) delete process.env.UNICOSM_UPSTREAM_GIT;
    else process.env.UNICOSM_UPSTREAM_GIT = saved.git;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a copy whose wrangler.jsonc was never changed takes the release's file as it is", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unicosm-update-"));
  const upstream = path.join(root, "upstream");
  const saved = { cwd: process.cwd(), git: process.env.UNICOSM_UPSTREAM_GIT, log: console.log };
  try {
    fs.mkdirSync(upstream);
    sh(upstream, "init", "--quiet", "-b", "main");
    sh(upstream, "config", "user.email", "test@example.invalid");
    sh(upstream, "config", "user.name", "Test");
    write(upstream, { "package.json": JSON.stringify({ version: "0.1.0" }), "wrangler.jsonc": "// one\n{}\n" });
    sh(upstream, "add", "-A");
    sh(upstream, "commit", "--quiet", "-m", "v1");
    sh(upstream, "tag", "v0.1.0");
    write(upstream, { "package.json": JSON.stringify({ version: "0.2.0" }), "wrangler.jsonc": "// two, with comments kept\n{ \"a\": 1 }\n" });
    sh(upstream, "add", "-A");
    sh(upstream, "commit", "--quiet", "-m", "v2");
    sh(upstream, "tag", "v0.2.0");
    const copy = path.join(root, "copy");
    sh(root, "clone", "--quiet", "--branch", "v0.1.0", upstream, copy);
    process.env.UNICOSM_UPSTREAM_GIT = upstream;
    process.chdir(copy);
    console.log = () => {};
    await main(["v0.2.0"]);
    assert.equal(fs.readFileSync("wrangler.jsonc", "utf8").replace(/\r\n/g, "\n"), "// two, with comments kept\n{ \"a\": 1 }\n");
  } finally {
    console.log = saved.log;
    process.chdir(saved.cwd);
    if (saved.git === undefined) delete process.env.UNICOSM_UPSTREAM_GIT;
    else process.env.UNICOSM_UPSTREAM_GIT = saved.git;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
