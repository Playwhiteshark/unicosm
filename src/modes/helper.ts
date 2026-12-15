/**
 * Mode 2 (and the simplest form of mode 3): the helper. It opens one
 * outbound WebSocket to the relay (UCL_RELAY_WS_URL) with this device's
 * token, and runs each tool call the relay forwards on the local connector.
 * Settings come from `study-connector setup relay`.
 */
export async function runHelper(): Promise<void> {
  const { main } = await import("../chatgpt/device-companion.js");
  await main();
}
