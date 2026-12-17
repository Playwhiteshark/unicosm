/**
 * Mode 2: the helper, on this computer or an always-on machine. It opens one
 * outbound WebSocket to the relay (UCL_RELAY_WS_URL) with this device's
 * token, and runs each tool call the relay forwards on the local connector.
 * Settings come from `unicosm setup relay`.
 */
export async function runHelper(): Promise<void> {
  const { main } = await import("../chatgpt/device-companion.js");
  await main();
}
