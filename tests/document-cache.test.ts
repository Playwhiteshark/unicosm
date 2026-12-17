import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DocumentCache } from "../src/cache/document-cache.js";

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function withCache(run: (cache: DocumentCache) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ucl-study-cache-"));
  const cache = new DocumentCache(root);
  try {
    await run(cache);
  } finally {
    await cache.clear();
  }
}

test("searches explicitly cached documents and preserves Moodle provenance", async () => {
  await withCache(async (cache) => {
    await cache.put({
      provenance: {
        provider: "moodle",
        sourceKey: "moodle:course:10:module:101",
        title: "Robot Motion Notes.pdf",
        mimeType: "application/pdf",
        courseId: 10,
        moduleId: 101,
        moduleName: "Robot Motion Notes",
        sectionNumber: 2,
        sectionName: "Kinematics",
      },
      format: "markdown",
      text: "# Kinematics\nInverse kinematics computes joint variables from a desired end-effector pose.",
      truncated: false,
      contentHash: hash("robot-motion-v1"),
    });

    await cache.put({
      provenance: {
        provider: "moodle",
        sourceKey: "moodle:course:10:module:102",
        title: "Control Notes.pdf",
        mimeType: "application/pdf",
        courseId: 10,
        moduleId: 102,
        moduleName: "Control Notes",
        sectionNumber: 3,
        sectionName: "Feedback",
      },
      format: "markdown",
      text: "# Feedback control\nA PID controller combines proportional, integral and derivative terms.",
      truncated: false,
      contentHash: hash("control-v1"),
    });

    const result = await cache.search("inverse kinematics", { courseId: 10 });
    assert.equal(result.cachedDocuments, 2);
    assert.ok(result.searchedChunks >= 2);
    assert.ok(result.matches.length >= 1);
    assert.equal(result.matches[0]?.sourceKey, "moodle:course:10:module:101");
    assert.equal(result.matches[0]?.provider, "moodle");
    assert.equal(result.matches[0]?.provenance.courseId, 10);
    assert.equal(result.matches[0]?.provenance.moduleId, 101);
    assert.equal(result.matches[0]?.provenance.sectionName, "Kinematics");
    assert.match(result.matches[0]?.snippet ?? "", /inverse kinematics/i);

    const status = await cache.status();
    assert.equal(status.cachedDocuments, 2);
    assert.deepEqual(status.providers, ["moodle"]);
  });
});

test("re-reading the same stable source replaces stale extracted content", async () => {
  await withCache(async (cache) => {
    const provenance = {
      provider: "moodle",
      sourceKey: "moodle:course:20:module:201",
      title: "Lecture.pdf",
      mimeType: "application/pdf",
      courseId: 20,
      moduleId: 201,
      moduleName: "Lecture",
    } as const;

    const first = await cache.put({
      provenance,
      format: "markdown",
      text: "The obsolete actuator uses a brushed motor.",
      truncated: false,
      contentHash: hash("lecture-v1"),
    });
    assert.equal(first.changed, true);
    assert.equal((await cache.search("obsolete")).matches.length, 1);

    const second = await cache.put({
      provenance,
      format: "markdown",
      text: "The revised actuator uses a brushless motor and encoder feedback.",
      truncated: false,
      contentHash: hash("lecture-v2"),
    });
    assert.equal(second.changed, true);
    assert.equal((await cache.search("obsolete")).matches.length, 0);
    assert.equal((await cache.search("brushless encoder")).matches[0]?.sourceKey, provenance.sourceKey);

    const unchanged = await cache.put({
      provenance,
      format: "markdown",
      text: "The revised actuator uses a brushless motor and encoder feedback.",
      truncated: false,
      contentHash: hash("lecture-v2"),
    });
    assert.equal(unchanged.changed, false);
  });
});

test("clearing the disposable cache leaves an empty searchable store", async () => {
  await withCache(async (cache) => {
    await cache.put({
      provenance: {
        provider: "moodle",
        sourceKey: "moodle:course:30:module:301",
        title: "Temporary.pdf",
        mimeType: "application/pdf",
        courseId: 30,
        moduleId: 301,
        moduleName: "Temporary",
      },
      format: "markdown",
      text: "Temporary cached teaching material.",
      truncated: false,
      contentHash: hash("temporary"),
    });

    await cache.clear();
    assert.equal((await cache.status()).cachedDocuments, 0);
    assert.deepEqual((await cache.search("teaching material")).matches, []);
  });
});

test("the cache's display path starts at the home folder, whatever the working folder", async () => {
  const { homeRelative } = await import("../src/cache/document-cache.js");
  const home = path.resolve("/fake-home");
  assert.equal(homeRelative(path.join(home, "AppData", "Roaming", "unicosm", "document-cache"), home), "~/AppData/Roaming/unicosm/document-cache");
  assert.equal(homeRelative(home, home), "~");
  const outside = path.resolve("/elsewhere/cache");
  assert.equal(homeRelative(outside, home), outside);
  assert.equal(homeRelative(path.resolve("/fake-home-2/cache"), home), path.resolve("/fake-home-2/cache"), "a sibling folder whose name starts the same isn't inside");
});
