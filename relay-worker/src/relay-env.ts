export type RelayEnv = Env & {
  OAUTH_KV: KVNamespace;
  PAIRING_SECRET: string;
  REVIEWER_PAIRING_SECRET: string;
  RUNTIME_URL?: string;
  RUNTIME_TOKEN?: string;
};
