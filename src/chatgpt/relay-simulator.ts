import { PRODUCTION_MAX_RESULT_BYTES } from "./production-tool-policy.js";
import {
  parseRelayToolCall,
  relayFailure,
  relaySuccess,
  type RelayToolCall,
  type RelayToolResult,
} from "./relay-protocol.js";

export type RelayDeviceHandler = (call: RelayToolCall) => Promise<string>;

type PairedDevice = {
  deviceId: string;
  online: boolean;
  handler: RelayDeviceHandler | undefined;
  serialTail: Promise<void>;
};

export type RelayDeviceStatus = {
  paired: boolean;
  deviceId: string | null;
  online: boolean;
};

export class InMemoryRelaySimulator {
  private readonly devicesByAccount = new Map<string, PairedDevice>();
  private readonly seenRequestIds = new Set<string>();

  pairDevice(accountId: string, deviceId: string, handler: RelayDeviceHandler): void {
    assertIdentifier("accountId", accountId);
    assertIdentifier("deviceId", deviceId);
    if (this.devicesByAccount.has(accountId)) {
      throw new Error("Account already has a paired device in the V1 relay simulator.");
    }
    this.devicesByAccount.set(accountId, {
      deviceId,
      online: true,
      handler,
      serialTail: Promise.resolve(),
    });
  }

  connectDevice(accountId: string, deviceId: string, handler: RelayDeviceHandler): void {
    const device = this.requirePairedDevice(accountId, deviceId);
    device.online = true;
    device.handler = handler;
  }

  disconnectDevice(accountId: string, deviceId: string): void {
    const device = this.requirePairedDevice(accountId, deviceId);
    device.online = false;
    device.handler = undefined;
  }

  status(accountId: string): RelayDeviceStatus {
    const device = this.devicesByAccount.get(accountId);
    if (!device) return { paired: false, deviceId: null, online: false };
    return { paired: true, deviceId: device.deviceId, online: device.online };
  }

  async forward(accountId: string, rawCall: unknown): Promise<RelayToolResult> {
    const call = parseRelayToolCall(rawCall);
    const replayKey = `${accountId}:${call.requestId}`;
    if (this.seenRequestIds.has(replayKey)) {
      throw new Error(`Duplicate relay requestId rejected: ${call.requestId}`);
    }
    this.seenRequestIds.add(replayKey);

    const device = this.devicesByAccount.get(accountId);
    if (!device) return relayFailure(call.requestId, "No paired device is available.");
    if (!device.online || !device.handler) {
      return relayFailure(call.requestId, "Paired device is offline.");
    }

    const expiresAt = Date.now() + call.deadlineMs;
    return enqueueDevice(device, async () => {
      const handler = device.handler;
      if (!device.online || !handler) {
        return relayFailure(call.requestId, "Paired device is offline.");
      }
      const remainingMs = expiresAt - Date.now();
      if (remainingMs <= 0) {
        return relayFailure(call.requestId, "Relay tool call deadline exceeded before execution.");
      }

      try {
        const content = await withTimeout(handler(call), remainingMs);
        if (Buffer.byteLength(content, "utf8") > PRODUCTION_MAX_RESULT_BYTES) {
          return relayFailure(call.requestId, "Relay tool result exceeded the production size limit.");
        }
        return relaySuccess(call.requestId, content);
      } catch (error) {
        return relayFailure(call.requestId, sanitizeError(error));
      }
    });
  }

  private requirePairedDevice(accountId: string, deviceId: string): PairedDevice {
    const device = this.devicesByAccount.get(accountId);
    if (!device || device.deviceId !== deviceId) {
      throw new Error("Paired device identity does not match this account.");
    }
    return device;
  }
}

function enqueueDevice(device: PairedDevice, run: () => Promise<RelayToolResult>): Promise<RelayToolResult> {
  const result = device.serialTail.then(run, run);
  device.serialTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Relay tool call deadline exceeded.")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sanitizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.replace(/[\r\n\t]+/g, " ").trim();
  return (normalized || "Relay tool call failed.").slice(0, 500);
}

function assertIdentifier(label: string, value: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new Error(`${label} must be 1-128 URL-safe characters.`);
  }
}
