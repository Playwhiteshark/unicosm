import type { AuthLedger } from "./src/auth-ledger.js";
import type { DeviceSession } from "./src/device-session.js";
import type { EgressTunnel } from "./src/egress-tunnel.js";
import type { StudentVault } from "./src/builtin/vault.js";

declare global {
  interface Env {
    DEVICE_SESSIONS: DurableObjectNamespace<DeviceSession>;
    EGRESS_TUNNEL: DurableObjectNamespace<EgressTunnel>;
    AUTH_LEDGER: DurableObjectNamespace<AuthLedger>;
    STUDENT_VAULT: DurableObjectNamespace<StudentVault>;
    /** Workers AI, used only to convert selected Moodle files to text (toMarkdown). */
    AI?: Ai;
    /** Optional: a bundled university profile (e.g. "ucl"), or a whole profile as JSON. */
    UNICOSM_PROFILE?: string;
    UNICOSM_PROFILE_JSON?: string;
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
