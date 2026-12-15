/**
 * Mode 1, "just this computer": the MCP server over stdio. An assistant on
 * this computer launches `unicosm serve` and talks to it through
 * stdin/stdout, so nothing may be printed to stdout here.
 */
export async function runLocal(): Promise<void> {
  await import("../index.js");
}
