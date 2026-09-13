import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { PROVIDER_READ_ONLY, registerForwardedTool, type DeviceForwarder } from "./relay-tools.js";

export function registerDiscoveryRelayTools(server: McpServer, forward: DeviceForwarder): void {
  registerForwardedTool(server, forward, {
    name: "ucl_discovery_record",
    title: "Read UCL Discovery record",
    description: "Read metadata and compact text for a numeric UCL Discovery record.",
    inputSchema: z.object({ eprintId: z.string().regex(/^\d+$/) }),
    annotations: PROVIDER_READ_ONLY,
  });
}
