import type { DeviceSession } from "./src/device-session.js";

declare global {
  interface Env {
    DEVICE_SESSIONS: DurableObjectNamespace<DeviceSession>;
    DEV_ACCOUNT_ID: string;
    MCP_DEV_TOKEN: string;
    DEVICE_TOKEN: string;
  }
}

export {};
