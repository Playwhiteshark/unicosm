import assert from "node:assert/strict";
import test from "node:test";

import { extractDownloadedToolResult, inferOfficeFileType } from "../src/documents/extract.js";

test("maps common study document MIME types and extensions", () => {
  assert.equal(inferOfficeFileType("application/pdf", "lecture"), "pdf");
  assert.equal(
    inferOfficeFileType("application/vnd.openxmlformats-officedocument.presentationml.presentation", "slides"),
    "pptx",
  );
  assert.equal(inferOfficeFileType("application/octet-stream", "notes.docx"), "docx");
  assert.equal(inferOfficeFileType("image/png", "diagram.png"), undefined);
});

test("passes through upstream text downloads while removing the metadata heading", async () => {
  const extracted = await extractDownloadedToolResult({
    content: [{
      type: "text",
      text: "**notes.txt** (text/plain)\n\nControl systems notes",
    }],
  });

  assert.equal(extracted.filename, "notes.txt");
  assert.equal(extracted.mimeType, "text/plain");
  assert.equal(extracted.format, "text");
  assert.equal(extracted.text, "Control systems notes");
  assert.equal(extracted.truncated, false);
});

test("does not try to reinterpret an unsupported embedded binary", async () => {
  await assert.rejects(
    () => extractDownloadedToolResult({
      content: [
        { type: "text", text: "**diagram.png** (image/png, 5 bytes) — embedded below." },
        {
          type: "resource",
          resource: {
            uri: "moodle://files/diagram.png",
            mimeType: "image/png",
            blob: Buffer.from("hello").toString("base64"),
          },
        },
      ],
    }),
    /Extraction is not enabled for image\/png/,
  );
});

test("propagates provider download errors rather than parsing them", async () => {
  await assert.rejects(
    () => extractDownloadedToolResult({
      isError: true,
      content: [{ type: "text", text: "Access denied" }],
    }),
    /Access denied/,
  );
});
