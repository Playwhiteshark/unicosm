import type { RelayDeviceHandler } from "./relay-simulator.js";

export type CompanionToolExecutor = {
  /** `deadlineAt` (epoch ms): when the relay stops waiting; work still queued by then is skipped. */
  callTool(name: string, argumentsValue: Record<string, unknown>, options?: { deadlineAt?: number }): Promise<string>;
};

export function createRelayCompanionHandler(executor: CompanionToolExecutor): RelayDeviceHandler {
  return async (call) => await executor.callTool(call.tool, call.arguments);
}
