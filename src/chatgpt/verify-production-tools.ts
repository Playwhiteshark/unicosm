import path from "node:path";
import { fileURLToPath } from "node:url";

import { ProductionMcpSession } from "./production-mcp-session.js";

async function main(): Promise<void> {
  const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
  const session = new ProductionMcpSession({
    command: process.execPath,
    args: [tsxCli, path.resolve("src/index.ts")],
  });

  await session.connect();
  try {
    const audit = await session.auditTools();
    console.log(JSON.stringify({
      approved: audit.approved.map((tool) => ({
        name: tool.name,
        title: tool.title ?? null,
        description: tool.description ?? null,
      })),
      missing: audit.missing,
      blockedDiscovered: audit.blockedDiscovered,
      providerRequestsPerformed: false,
      note: "This verifier performs MCP discovery only and does not invoke provider tools.",
    }, null, 2));

    if (audit.missing.length > 0) process.exitCode = 1;
  } finally {
    await session.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Production tool verification failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
