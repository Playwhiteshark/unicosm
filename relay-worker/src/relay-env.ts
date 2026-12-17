export type RelayEnv = Env & {
  OAUTH_KV: KVNamespace;
  PAIRING_SECRET: string;
  /** Optional: the reviewer demo account is off without it. */
  REVIEWER_PAIRING_SECRET?: string;
};
