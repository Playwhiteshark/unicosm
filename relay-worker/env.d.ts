import type { AuthLedger } from "./src/auth-ledger.js";
import type { DeviceSession } from "./src/device-session.js";
import type { EgressTunnel } from "./src/egress-tunnel.js";

declare global {
  interface Env {
    DEVICE_SESSIONS: DurableObjectNamespace<DeviceSession>;
    EGRESS_TUNNEL: DurableObjectNamespace<EgressTunnel>;
    AUTH_LEDGER: DurableObjectNamespace<AuthLedger>;
    DEV_ACCOUNT_ID: string;
    MCP_DEV_TOKEN: string;
    DEVICE_TOKEN: string;
    RUNTIME_TOKEN?: string;
    EGRESS_AGENT_TOKEN?: string;
    ADMIN_AGENT_TOKEN?: string;
    ADMIN_CLIENT_TOKEN?: string;
    /** Optional public https origin of this relay, for OAuth metadata. */
    RELAY_PUBLIC_ORIGIN?: string;
  }
}

export {};
