export type RelayEnv = Env & {
  OAUTH_KV: KVNamespace;
  PAIRING_SECRET: string;
  REVIEWER_PAIRING_SECRET?: string;
};
