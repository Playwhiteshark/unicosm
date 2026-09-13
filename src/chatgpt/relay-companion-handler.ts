import type { RelayDeviceHandler } from "./relay-simulator.js";

export type CompanionToolExecutor = {
  callTool(name: string, argumentsValue: Record<string, unknown>): Promise<string>;
};

export function createRelayCompanionHandler(executor: CompanionToolExecutor): RelayDeviceHandler {
  return async (call) => await executor.callTool(call.tool, call.arguments);
}
