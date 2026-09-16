import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import {
  LOCAL_CACHE_WRITE,
  PROVIDER_READ_ONLY,
  registerForwardedTool,
  type DeviceForwarder,
} from "./relay-tools.js";

export function registerMoodleRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "moodle_status",
    title: "UCL Moodle status",
    description: "Check the active read-only Moodle transport and authenticated site status.",
    inputSchema: z.object({}),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_courses",
    title: "List UCL Moodle courses",
    description: "List the authenticated student's enrolled Moodle courses.",
    inputSchema: z.object({}),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_course_outline",
    title: "Read Moodle course outline",
    description: "Read sections and activities for one enrolled Moodle course.",
    inputSchema: z.object({ courseId: z.number().int().positive() }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_resources",
    title: "List Moodle resources",
    description: "List files and activity links for a course, grouped by section. Downloadable files use opaque, short-lived file IDs rather than authenticated Moodle URLs.",
    inputSchema: z.object({ courseId: z.number().int().positive() }),
    annotations: PROVIDER_READ_ONLY,
  });
  registerForwardedTool(server, forward, {
    name: "moodle_read_resource",
    title: "Read selected Moodle document",
    description: "Fetch one explicitly selected Moodle resource and extract model-friendly text or Markdown. Successful reads may enter the disposable local document cache.",
    inputSchema: z.object({
      fileId: z.string().min(1),
      format: z.enum(["markdown", "text"]).default("markdown"),
    }),
    annotations: LOCAL_CACHE_WRITE,
  });
}
