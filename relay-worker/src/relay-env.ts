export type RelayEnv = Env & {
  OAUTH_KV: KVNamespace;
  PAIRING_SECRET: string;
  REVIEWER_PAIRING_SECRET: string;
  RUNTIME_URL?: string;
  RUNTIME_TOKEN?: string;
  /** JSON registry of additional student accounts; see account-registry.ts. */
  ACCOUNT_REGISTRY?: string;
  EGRESS_AGENT_TOKEN?: string;
  ADMIN_AGENT_TOKEN?: string;
  ADMIN_CLIENT_TOKEN?: string;
  EGRESS_TUNNEL: DurableObjectNamespace;
};
