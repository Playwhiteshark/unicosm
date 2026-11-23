import assert from "node:assert/strict";
import test from "node:test";

import { assertDiscoveryFileUrl, discoveryRecordUrl, extractDiscoveryFiles, htmlToCompactText } from "../src/providers/discovery.js";
import { listExportUrl, moduleListsUrl, normalizeModuleCode, parseModuleLists } from "../src/providers/talis.js";
import { describeRequestError } from "../src/providers/request-errors.js";

test("normalizes UCL module codes for Talis", () => {
  assert.equal(normalizeModuleCode("  COMP0001  "), "comp0001");
  assert.throws(() => normalizeModuleCode("COMP 0001"));
});

test("builds Talis list-linking URLs", () => {
  assert.equal(
    moduleListsUrl("https://readinglists.ucl.ac.uk", "COMP0001").toString(),
    "https://readinglists.ucl.ac.uk/modules/comp0001/lists.json",
  );
  assert.equal(
    moduleListsUrl("https://readinglists.ucl.ac.uk", "COMP0001", "2026-27").toString(),
    "https://readinglists.ucl.ac.uk/modules/comp0001/lists/2026-27.json",
  );
});

test("converts only same-host reading list URLs to provider exports", () => {
  assert.equal(
    listExportUrl("https://readinglists.ucl.ac.uk", "https://readinglists.ucl.ac.uk/lists/ABC123.html", "csv").toString(),
    "https://readinglists.ucl.ac.uk/lists/ABC123.csv",
  );
  assert.throws(() => listExportUrl("https://readinglists.ucl.ac.uk", "https://evil.example/lists/ABC123", "csv"));
});

test("maps UCL Talis aliases onto the working base host", () => {
  const base = "https://ucl.rl.talis.com";
  for (const input of [
    "http://readinglists.ucl.ac.uk/lists/ce84855a-1ff2-49f1-b675-3e1972a60520",
    "https://readinglists.ucl.ac.uk/lists/ce84855a-1ff2-49f1-b675-3e1972a60520.html",
    "https://rl.talis.com/3/ucl/lists/ce84855a-1ff2-49f1-b675-3e1972a60520.html?lang=en",
    "https://ucl.rl.talis.com/lists/ce84855a-1ff2-49f1-b675-3e1972a60520",
  ]) {
    assert.equal(
      listExportUrl(base, input, "csv").toString(),
      "https://ucl.rl.talis.com/lists/ce84855a-1ff2-49f1-b675-3e1972a60520.csv",
      input,
    );
  }
  assert.throws(() => listExportUrl(base, "https://rl.talis.com/3/other/lists/abc", "csv"));
  assert.throws(() => listExportUrl(base, "https://ucl.rl.talis.com/lists/abc/../../admin", "csv"));
});

test("parses Talis RDF/JSON module lists with time periods", () => {
  const ns = "http://purl.org/vocab/resourcelist/schema#";
  const temp = "http://lists.talis.com/schema/temp#";
  const data = {
    "http://readinglists.ucl.ac.uk/modules/comp0001": {
      [`${ns}usesList`]: [
        { type: "uri", value: "http://readinglists.ucl.ac.uk/lists/old-list" },
        { type: "uri", value: "http://readinglists.ucl.ac.uk/lists/new-list" },
      ],
    },
    "http://readinglists.ucl.ac.uk/lists/old-list": {
      "http://rdfs.org/sioc/spec/name": [{ type: "literal", value: "Old list " }],
      [`${temp}hasTimePeriod`]: [{ type: "uri", value: "http://readinglists.ucl.ac.uk/config/p1" }],
      [`${ns}lastPublished`]: [{ type: "literal", value: "2025-07-01T00:00:00+00:00" }],
    },
    "http://readinglists.ucl.ac.uk/lists/new-list": {
      "http://rdfs.org/sioc/spec/name": [{ type: "literal", value: "New list" }],
      [`${temp}hasTimePeriod`]: [{ type: "uri", value: "http://readinglists.ucl.ac.uk/config/p2" }],
    },
    "http://readinglists.ucl.ac.uk/config/p1": {
      "http://purl.org/dc/terms/title": [{ type: "literal", value: "Academic Year 2025/26" }],
      [`${temp}active`]: [{ type: "literal", value: "false" }],
    },
    "http://readinglists.ucl.ac.uk/config/p2": {
      "http://purl.org/dc/terms/title": [{ type: "literal", value: "Academic Year 2026/27" }],
      [`${temp}slug`]: [{ type: "literal", value: "academic-year-202627" }],
      [`${temp}active`]: [{ type: "literal", value: "true" }],
    },
  };
  const lists = parseModuleLists("https://ucl.rl.talis.com", data);
  assert.deepEqual(lists?.map((list) => [list.title, list.url, list.timePeriodActive]), [
    ["New list", "https://ucl.rl.talis.com/lists/new-list", true],
    ["Old list", "https://ucl.rl.talis.com/lists/old-list", false],
  ]);
  assert.equal(lists?.[0]?.timePeriodSlug, "academic-year-202627");
  assert.deepEqual(
    parseModuleLists("https://ucl.rl.talis.com", { "https://readinglists.ucl.ac.uk/lists/x": " X " }),
    [{ title: "X", url: "https://ucl.rl.talis.com/lists/x" }],
  );
  assert.equal(parseModuleLists("https://ucl.rl.talis.com", [1, 2]), undefined);
});

test("request errors include nested network causes but redact URL parameters", () => {
  const cause = Object.assign(new Error("connect ETIMEDOUT https://example.test/a.csv?token=secret"), { code: "ETIMEDOUT" });
  const message = describeRequestError(new TypeError("fetch failed", { cause }));
  assert.match(message, /fetch failed; caused by ETIMEDOUT/);
  assert.doesNotMatch(message, /secret/);
});

test("builds and validates UCL Discovery URLs", () => {
  assert.equal(
    discoveryRecordUrl("https://discovery.ucl.ac.uk", "10102135").toString(),
    "https://discovery.ucl.ac.uk/id/eprint/10102135/",
  );
  assert.throws(() => discoveryRecordUrl("https://discovery.ucl.ac.uk", "abc"));
  assert.doesNotThrow(() => assertDiscoveryFileUrl("https://discovery.ucl.ac.uk", "https://discovery.ucl.ac.uk/id/eprint/10102135/1/paper.pdf"));
  assert.throws(() => assertDiscoveryFileUrl("https://discovery.ucl.ac.uk", "https://evil.example/id/eprint/10102135/1/paper.pdf"));
});

test("extracts same-record-style Discovery file links and compact text", () => {
  const html = `
    <html><head><style>.hidden{display:none}</style></head><body>
      <h1>Example &amp; Record</h1>
      <script>doNotKeep()</script>
      <p>Abstract text.</p>
      <a href="/id/eprint/123/1/paper.pdf">Paper.pdf</a>
      <a href="https://evil.example/bad.pdf">Bad</a>
    </body></html>`;
  assert.match(htmlToCompactText(html), /Example & Record/);
  assert.doesNotMatch(htmlToCompactText(html), /doNotKeep/);
  assert.deepEqual(extractDiscoveryFiles("https://discovery.ucl.ac.uk", html), [
    { name: "Paper.pdf", url: "https://discovery.ucl.ac.uk/id/eprint/123/1/paper.pdf" },
  ]);
});
