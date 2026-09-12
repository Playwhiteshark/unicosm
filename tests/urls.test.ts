import assert from "node:assert/strict";
import test from "node:test";

import { assertDiscoveryFileUrl, discoveryRecordUrl, extractDiscoveryFiles, htmlToCompactText } from "../src/providers/discovery.js";
import { listExportUrl, moduleListsUrl, normalizeModuleCode } from "../src/providers/talis.js";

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
