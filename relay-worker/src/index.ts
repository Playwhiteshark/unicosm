import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";

import { builtinReady, dailyCheck, runBuiltin } from "./builtin/runtime.js";
import { StudentVault } from "./builtin/vault.js";
import { forwardToCloudRuntime } from "./cloud-runtime.js";
import { AuthLedger } from "./auth-ledger.js";
import { DeviceSession, type DeviceToolCall, type DeviceToolResult } from "./device-session.js";
import { EgressTunnel } from "./egress-tunnel.js";
import { UNICOSM_VERSION } from "./builtin/version.js";
import { routeForGrant } from "./grant-route.js";
import { canonicalRelayOrigin, createRelayOAuthProvider, type RequiredFetchHandler } from "./oauth-provider.js";
import type { RelayEnv } from "./relay-env.js";
import { registerCoreRelayTools } from "./relay-core-tools.js";
import { registerDiscoveryRelayTools } from "./relay-discovery-tools.js";
import { registerLibraryRelayTools } from "./relay-library-tools.js";
import { registerTimetableRelayTools } from "./relay-timetable-tools.js";
import { registerMoodleRelayTools } from "./relay-moodle-tools.js";
import { registerReadingRelayTools } from "./relay-reading-tools.js";
import { registerUnionRelayTools } from "./relay-union-tools.js";
import { installOAuthToolList } from "./relay-tools.js";
import { forwardReviewerDemo } from "./reviewer-demo.js";
import { route as routeCall } from "./routing.js";

export { AuthLedger, DeviceSession, EgressTunnel, StudentVault };

function createServer(env: RelayEnv, origin: string): McpServer {
  const server = new McpServer(
    { name: "unicosm-relay", version: UNICOSM_VERSION },
    {
      instructions: [
        "Unicosm relay exposes a read-only study tool surface.",
        "Normal user grants forward to the always-on cloud connector (or the paired local connector when no cloud runtime is configured); the dedicated reviewer grant serves synthetic deterministic fixtures without UCL credentials.",
        "Use Moodle tools for enrolled course content and moodle_course_grades for the student's own published grades and feedback (one call per course; \"not-shown\" is not a zero; quizzes missing from the report: moodle_quiz_results), union_* for the student's authenticated Students' Union UCL account state, reading_list_* for lecturer reading lists, library_* for UCL Explore discovery, ucl_discovery_record for known Discovery records, and document_search only for previously read local cached documents.",
        "When the student names a Moodle activity without a course (\"open the IPAC thing\", \"have I done lab 7?\"), call moodle_find_activity first rather than guessing a course; its completion field says whether they have done it (\"not-tracked\" is not \"not done\"). For deadlines or instructions staff posted, read moodle_announcements for the course.",
        "If a Moodle or Union tool says the student must sign in again, show them the private sign-in link from the error verbatim; they open it on any device, sign in normally, then retry.",
        "If connector_status has an \"update\" field (with a computer connected it reports the computer and the Worker separately), a newer Unicosm is out (it may carry security fixes): tell the student once, with the steps it gives.",
        "For the student's own Union memberships, bookings, tickets, orders, courses/training, submissions, elections or saved items, prefer union_account_section over public Union listings.",
      ].join(" "),
    },
  );

  const forward = async (call: DeviceToolCall): Promise<DeviceToolResult> => {
    // A grant for any account other than the owner or the reviewer demo is
    // refused; there is no fallback to the owner.
    const route = routeForGrant(env, authenticatedAccountId());
    if (route.kind === "reviewer") return forwardReviewerDemo(call);
    if (route.kind === "denied") {
      return { type: "tool_result", requestId: call.requestId, ok: false, error: "Authenticated relay account is not recognized." };
    }
    if (route.kind === "owner-runtime") return await forwardToCloudRuntime(route.runtime, call);
    // Owner without a cloud runtime: the paired computer answers first when it is
    // connected; the Worker's own runtime answers otherwise (see routing.ts).
    const stub = env.DEVICE_SESSIONS.get(env.DEVICE_SESSIONS.idFromName(env.DEV_ACCOUNT_ID));
    const result = await routeCall(call, {
      computerOnline: () => stub.online(),
      computer: (c) => stub.forward(c),
      workerReady: () => builtinReady(env, env.DEV_ACCOUNT_ID),
      worker: (c) => runBuiltin(env, env.DEV_ACCOUNT_ID, origin, c),
    });
    if (!result.ok && /device is offline/i.test(result.error) && (call.tool.startsWith("moodle_") || call.tool.startsWith("union_") || call.tool.startsWith("timetable_"))) {
      return { ...result, error: `${result.error} Open /setup on this connector's address to sign in from any device without a computer.` };
    }
    return result;
  };

  registerCoreRelayTools(server, forward);
  registerMoodleRelayTools(server, forward);
  registerUnionRelayTools(server, forward);
  registerReadingRelayTools(server, forward);
  registerLibraryRelayTools(server, forward);
  registerDiscoveryRelayTools(server, forward);
  registerTimetableRelayTools(server, forward);
  installOAuthToolList(server);

  return server;
}

function authenticatedAccountId(): string | null {
  const auth = getMcpAuthContext();
  const accountId = auth?.props?.accountId;
  return typeof accountId === "string" && accountId.length > 0 ? accountId : null;
}

const mcpApiHandler = {
  async fetch(request: Request, env: RelayEnv, ctx: ExecutionContext): Promise<Response> {
    const origin = canonicalRelayOrigin(request, env);
    return await createMcpHandler(() => createServer(env, origin))(request, env, ctx);
  },
} satisfies RequiredFetchHandler;

export default {
  async fetch(request: Request, env: RelayEnv, ctx: ExecutionContext): Promise<Response> {
    const provider = createRelayOAuthProvider(request, mcpApiHandler, env);
    return await provider.fetch(request, env, ctx);
  },
  async scheduled(_controller: ScheduledController, env: RelayEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(dailyCheck(env));
  },
} satisfies ExportedHandler<RelayEnv>;
