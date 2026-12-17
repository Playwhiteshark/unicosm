import assert from "node:assert/strict";
import test from "node:test";

import {
  PRODUCTION_MAX_ARGUMENT_BYTES,
  PRODUCTION_TOOL_NAMES,
  assertArgumentsWithinProductionLimit,
  assertProductionToolName,
  auditProductionTools,
  assertProductionToolAnnotations,
  expectedProductionToolAnnotations,
  normalizeProductionToolResult,
} from "../src/chatgpt/production-tool-policy.js";

function descriptor(name: string) {
  return {
    name,
    title: name,
    description: `Tool ${name}`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  };
}

test("production allowlist excludes raw and overly broad tools", () => {
  assert.ok(PRODUCTION_TOOL_NAMES.includes("read_resource"));
  assert.ok(PRODUCTION_TOOL_NAMES.includes("union_status"));
  assert.ok(PRODUCTION_TOOL_NAMES.includes("union_account_section"));
  assert.ok(PRODUCTION_TOOL_NAMES.includes("course_grades"));
  assert.ok(PRODUCTION_TOOL_NAMES.includes("quiz_results"));
  assert.ok(PRODUCTION_TOOL_NAMES.includes("find_activity"));
  assert.ok(PRODUCTION_TOOL_NAMES.includes("announcements"));
  assert.deepEqual(expectedProductionToolAnnotations("announcements"), {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  assert.deepEqual(expectedProductionToolAnnotations("course_grades"), {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  assert.equal(PRODUCTION_TOOL_NAMES.includes("union_account_overview" as never), false);
  assert.equal(PRODUCTION_TOOL_NAMES.includes("fetch_resource" as never), false);
  assert.equal(PRODUCTION_TOOL_NAMES.includes("ucl_discovery_fetch_open_file" as never), false);
  assert.throws(() => assertProductionToolName("fetch_resource"), /not approved/i);
  assert.throws(() => assertProductionToolName("union_account_overview"), /not approved/i);
});

test("production annotations identify the single local-cache-writing tool", () => {
  assert.deepEqual(expectedProductionToolAnnotations("read_resource"), {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  });
  assert.deepEqual(expectedProductionToolAnnotations("courses"), {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  assert.doesNotThrow(() => assertProductionToolAnnotations(
    "read_resource",
    expectedProductionToolAnnotations("read_resource"),
  ));
  assert.throws(
    () => assertProductionToolAnnotations("read_resource", {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }),
    /unexpected readOnlyHint/,
  );
});

test("audits discovered tools and reports blocked tools", () => {
  const audit = auditProductionTools([
    descriptor("fetch_resource"),
    descriptor("courses"),
    descriptor("union_account_overview"),
    descriptor("union_account_section"),
    descriptor("connector_status"),
    descriptor("ucl_discovery_fetch_open_file"),
  ]);
  assert.deepEqual(audit.approved.map((tool) => tool.name), [
    "connector_status",
    "courses",
    "union_account_section",
  ]);
  assert.deepEqual(audit.blockedDiscovered, [
    "fetch_resource",
    "ucl_discovery_fetch_open_file",
    "union_account_overview",
  ]);
  assert.ok(audit.missing.includes("document_search"));
});

test("rejects duplicate approved tool discovery", () => {
  assert.throws(
    () => auditProductionTools([descriptor("connector_status"), descriptor("connector_status")]),
    /duplicate approved/i,
  );
});

test("rejects approved tools without an object input schema", () => {
  assert.throws(
    () => auditProductionTools([{ name: "connector_status", inputSchema: null }]),
    /no object input schema/i,
  );
});

test("normalizes MCP text and preserves multiple text parts", () => {
  const result = normalizeProductionToolResult("courses", {
    content: [
      { type: "text", text: "first" },
      { type: "text", text: "second" },
    ],
  });
  assert.equal(result, "first\nsecond");
});

test("rejects non-text MCP content", () => {
  assert.throws(
    () => normalizeProductionToolResult("some_tool", {
      content: [{ type: "resource" }],
    }),
    /non-text MCP content/i,
  );
});

test("preserves MCP error text as an error", () => {
  assert.throws(
    () => normalizeProductionToolResult("learning_platform_status", {
      isError: true,
      content: [{ type: "text", text: "authentication required" }],
    }),
    /authentication required/,
  );
});

test("enforces argument and result byte limits", () => {
  assert.doesNotThrow(() => assertArgumentsWithinProductionLimit({ query: "small" }));
  assert.throws(
    () => assertArgumentsWithinProductionLimit({ query: "x".repeat(PRODUCTION_MAX_ARGUMENT_BYTES) }),
    /exceed/i,
  );
  assert.throws(
    () => normalizeProductionToolResult("document_search", {
      content: [{ type: "text", text: "0123456789" }],
    }, 5),
    /exceeds/i,
  );
});
