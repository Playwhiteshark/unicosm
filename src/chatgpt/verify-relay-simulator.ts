import path from "node:path";
import { fileURLToPath } from "node:url";

import { ProductionMcpSession } from "./production-mcp-session.js";
import { createRelayCompanionHandler } from "./relay-companion-handler.js";
import { InMemoryRelaySimulator } from "./relay-simulator.js";

async function main(): Promise<void> {
  const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
  const session = new ProductionMcpSession({
    command: process.execPath,
    args: [tsxCli, path.resolve("src/index.ts")],
  });

  await session.connect();
  try {
    const relay = new InMemoryRelaySimulator();
    relay.pairDevice("local_account", "local_device", createRelayCompanionHandler(session));

    const result = await relay.forward("local_account", {
      type: "tool_call",
      requestId: "relay_verify_00000001",
      tool: "connector_status",
      arguments: {},
      deadlineMs: 5_000,
    });

    console.log(JSON.stringify({
      relayStatus: relay.status("local_account"),
      result,
      providerRequestsPerformed: false,
      note: "The verifier routes connector_status through the simulated relay into the real local stdio MCP server.",
    }, null, 2));

    if (!result.ok) process.exitCode = 1;
  } finally {
    await session.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Relay simulator verification failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
