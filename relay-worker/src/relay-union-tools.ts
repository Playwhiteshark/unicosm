import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import {
  PROVIDER_READ_ONLY,
  registerForwardedTool,
  type DeviceForwarder,
} from "./relay-tools.js";

const UNION_ACCOUNT_SECTIONS = [
  "memberships",
  "bookings",
  "tickets",
  "orders",
  "courses",
  "submissions",
  "elections",
  "saved",
] as const;

export function registerUnionRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "union_status",
    title: "Students' Union UCL account status",
    description: "Check whether the paired local Students' Union UCL browser session is authenticated.",
    inputSchema: z.object({}),
    annotations: PROVIDER_READ_ONLY,
  });

  registerForwardedTool(server, forward, {
    name: "union_account_section",
    title: "Read a Students' Union UCL private account section",
    description: "Read one authenticated Students' Union UCL account section as bounded text. Supported sections are memberships, bookings, tickets, orders, courses/training, submissions, elections, and saved items. Use this private account source instead of inferring the student's own state from public Union listings.",
    inputSchema: z.object({
      section: z.enum(UNION_ACCOUNT_SECTIONS),
    }),
    annotations: PROVIDER_READ_ONLY,
  });
}
