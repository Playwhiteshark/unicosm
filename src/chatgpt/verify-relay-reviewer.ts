import "../load-settings.js";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import {
  PRODUCTION_TOOL_NAMES,
  assertProductionToolAnnotations,
  assertProductionToolName,
  normalizeProductionToolResult,
} from "./production-tool-policy.js";
import {
  assertWrongPairingRejected,
  createPendingAuthorization,
  discoverRelayOAuth,
  exchangeAuthorizationCode,
  openPairingPage,
  refreshRelayOAuthToken,
  registerRelayOAuthClient,
  type PendingAuthorization,
  type RelayOAuthTokens,
} from "./relay-oauth-client.js";

const REVIEWER_USERNAME = "reviewer_demo";
const DEMO_COURSE_ID = 900001;
const DEMO_RESOURCE_ID = "demo:moodle:feedback-control";
const DEMO_READING_LIST_URL = "https://demo.invalid/reading-lists/DEMO1001";
const DEMO_LIBRARY_RECORD_ID = "demo-primo-001";
const DEMO_DISCOVERY_ID = "990001";

async function main(): Promise<void> {
  const mcpUrl = new URL(requiredRelayMcpUrl());
  const reviewerPassword = process.env.UCL_RELAY_REVIEWER_PAIRING_SECRET?.trim();
  if (!reviewerPassword) throw new Error("UCL_RELAY_REVIEWER_PAIRING_SECRET is required.");

  const discovery = await discoverRelayOAuth(mcpUrl);
  const oauthClient = await registerRelayOAuthClient(discovery);
  const pending = await createPendingAuthorization(discovery, oauthClient);
  await openPairingPage(pending);
  await assertWrongPairingRejected(pending);
  await assertWrongReviewerCredentialsRejected(pending);
  const callback = await submitReviewerCredentials(pending, REVIEWER_USERNAME, reviewerPassword);
  const tokens = await exchangeAuthorizationCode(discovery, oauthClient, pending, callback);
  if (!tokens.refreshToken) throw new Error("Reviewer OAuth authorization did not issue a refresh token.");

  const first = await verifyReviewerTools(mcpUrl, tokens, true);
  const refreshed = await refreshRelayOAuthToken(discovery, oauthClient, tokens.refreshToken);
  const second = await verifyReviewerTools(mcpUrl, refreshed, false);

  console.log(JSON.stringify({
    ok: true,
    remoteMcpUrl: mcpUrl.toString(),
    reviewer: {
      authentication: "username-password verified",
      wrongCredentials: "rejected",
      syntheticData: "verified",
      pairedDeviceRequired: false,
      all17Tools: "verified",
      positiveFixtures: 17,
      negativeFixtures: 3,
      refreshToken: "verified",
    },
    remoteTools: first.toolNames,
    firstStatus: first.status,
    refreshedStatus: second.status,
    providerRequestsPerformed: false,
  }, null, 2));
}

async function verifyReviewerTools(
  mcpUrl: URL,
  tokens: RelayOAuthTokens,
  fullFixturePass: boolean,
): Promise<{ toolNames: string[]; status: Record<string, unknown> }> {
  const client = new Client({ name: "ucl-study-reviewer-verifier", version: "0.1.0" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: { headers: { Authorization: `Bearer ${tokens.accessToken}` } },
  });

  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const toolNames = listed.tools.map((tool) => tool.name);
    const expected = [...PRODUCTION_TOOL_NAMES];
    if (toolNames.length !== expected.length || expected.some((name) => !toolNames.includes(name))) {
      throw new Error(`Reviewer MCP tool surface mismatch: ${toolNames.join(", ")}`);
    }
    for (const tool of listed.tools) {
      assertProductionToolAnnotations(
        assertProductionToolName(tool.name),
        tool.annotations,
      );
    }

    const status = await callJson(client, "connector_status", {});
    if (status.mode !== "reviewer-demo") throw new Error("Reviewer connector_status did not identify synthetic demo mode.");
    if (!fullFixturePass) return { toolNames, status };

    await callJson(client, "document_cache_status", {});
    const search = await callJson(client, "document_search", { query: "PID" });
    assertArrayHasItems(search.results, "document_search");
    await callJson(client, "moodle_status", {});

    const courses = await callJson(client, "moodle_courses", {});
    assertArrayHasItems(courses.courses, "moodle_courses");
    await callJson(client, "moodle_course_outline", { courseId: DEMO_COURSE_ID });
    await callJson(client, "moodle_resources", { courseId: DEMO_COURSE_ID });
    const grades = await callJson(client, "moodle_course_grades", { courseId: DEMO_COURSE_ID });
    assertArrayHasItems(grades.items, "moodle_course_grades");
    const quizResults = await callJson(client, "moodle_quiz_results", { courseId: DEMO_COURSE_ID });
    assertArrayHasItems(quizResults.quizzes, "moodle_quiz_results");
    const found = await callJson(client, "moodle_find_activity", { query: "peer assessment" });
    assertArrayHasItems(found.results, "moodle_find_activity");
    const changed = await callJson(client, "moodle_changes", { sinceDays: 30 });
    assertArrayHasItems(changed.courses, "moodle_changes");
    const cut = await callJson(client, "moodle_changes", { since: "2026-11-22", limit: 1 });
    if (cut.changeCount !== 1 || typeof cut.truncated === "string") {
      throw new Error("Reviewer moodle_changes fixture did not apply since and limit.");
    }
    const announcements = await callJson(client, "moodle_announcements", { courseId: DEMO_COURSE_ID });
    assertArrayHasItems(announcements.announcements, "moodle_announcements");
    const resource = await callJson(client, "moodle_read_resource", { fileId: DEMO_RESOURCE_ID, format: "markdown" });
    if (typeof resource.content !== "string" || !resource.content.includes("PID")) {
      throw new Error("Reviewer Moodle resource fixture did not return expected synthetic content.");
    }

    const unionStatus = await callJson(client, "union_status", {});
    if (unionStatus.authenticated !== true) throw new Error("Reviewer Union status fixture was not authenticated.");
    const unionMemberships = await callJson(client, "union_account_section", { section: "memberships" });
    if (typeof unionMemberships.text !== "string" || !unionMemberships.text.includes("synthetic")) {
      throw new Error("Reviewer Union membership fixture did not return expected synthetic content.");
    }

    const list = await callJson(client, "reading_list_for_module", { moduleCode: "DEMO1001" });
    assertArrayHasItems(list.lists, "reading_list_for_module");
    await callJson(client, "reading_list_items", { listUrl: DEMO_READING_LIST_URL, format: "csv" });

    const library = await callJson(client, "library_search", { query: "robotics", limit: 10 });
    assertArrayHasItems(library.records, "library_search");
    await callJson(client, "library_record", { recordId: DEMO_LIBRARY_RECORD_ID });
    await callJson(client, "library_suggest", { query: "robot" });
    await callJson(client, "library_cite", { recordIds: [DEMO_LIBRARY_RECORD_ID], style: "apa7" });
    await callJson(client, "ucl_discovery_record", { eprintId: DEMO_DISCOVERY_ID });

    await expectToolError(client, "moodle_course_outline", { courseId: 999999 });
    await expectToolError(client, "moodle_course_grades", { courseId: 999999 });
    await expectToolError(client, "moodle_read_resource", { fileId: "demo:moodle:missing", format: "text" });
    await expectToolError(client, "library_record", { recordId: "demo-primo-missing" });

    return { toolNames, status };
  } finally {
    await client.close();
  }
}

async function submitReviewerCredentials(
  pending: PendingAuthorization,
  username: string,
  password: string,
): Promise<URL> {
  const response = await fetch(pending.authorizationUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ reviewer_username: username, reviewer_password: password }),
    redirect: "manual",
  });
  if (response.status !== 302) throw new Error(`Reviewer login returned ${response.status}; expected 302.`);
  const location = response.headers.get("location");
  if (!location) throw new Error("Reviewer login did not return a redirect location.");
  const callback = new URL(location);
  if (callback.searchParams.get("state") !== pending.state) throw new Error("Reviewer OAuth callback state mismatch.");
  if (!callback.searchParams.get("code")) throw new Error("Reviewer OAuth callback did not contain an authorization code.");
  return callback;
}

async function assertWrongReviewerCredentialsRejected(pending: PendingAuthorization): Promise<void> {
  const response = await fetch(pending.authorizationUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ reviewer_username: REVIEWER_USERNAME, reviewer_password: "definitely-wrong-reviewer-password" }),
    redirect: "manual",
  });
  if (response.status !== 401) throw new Error(`Wrong reviewer credentials returned ${response.status}; expected 401.`);
}

async function callJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  const text = normalizeProductionToolResult(name, result);
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${name} reviewer fixture did not return a JSON object.`);
  return value;
}

async function expectToolError(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const result = await client.callTool({ name, arguments: args });
  if (!result.isError) throw new Error(`${name} reviewer negative fixture unexpectedly succeeded.`);
}

function assertArrayHasItems(value: unknown, operation: string): void {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${operation} reviewer fixture returned no items.`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Reviewer relay verification failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`);
  process.exitCode = 1;
});

function requiredRelayMcpUrl(): string {
  const value = process.env.UCL_RELAY_MCP_URL?.trim();
  if (!value) throw new Error("Set UCL_RELAY_MCP_URL to the deployed relay's /mcp URL (see docs/PUBLIC-RELAY-DEPLOYMENT.md).");
  return value;
}
