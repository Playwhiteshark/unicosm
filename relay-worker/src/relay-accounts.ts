import { enabledAccount, type RegistryEnv } from "./account-registry.js";
import { cloudRuntimeConfigured, type CloudRuntimeTarget } from "./cloud-runtime.js";
import { REVIEWER_ACCOUNT_ID } from "./reviewer-demo.js";

export type AccountRoute =
  | { kind: "reviewer" }
  | { kind: "owner-device" }
  | { kind: "runtime"; accountId: string; runtime: CloudRuntimeTarget }
  | { kind: "denied" };

type RouteEnv = RegistryEnv & { RUNTIME_URL?: string; RUNTIME_TOKEN?: string };

/**
 * Resolve where an authenticated grant's calls go. The account ID comes only
 * from the OAuth grant props bound at authorization time, never from tool
 * arguments or client headers. Unknown or disabled accounts are denied; there
 * is no fallback to the owner runtime.
 */
export function routeForAccount(env: RouteEnv, accountId: string | null): AccountRoute {
  if (!accountId) return { kind: "denied" };
  if (accountId === REVIEWER_ACCOUNT_ID) return { kind: "reviewer" };
  if (accountId === env.DEV_ACCOUNT_ID) {
    if (cloudRuntimeConfigured(env)) {
      return { kind: "runtime", accountId, runtime: { RUNTIME_URL: env.RUNTIME_URL, RUNTIME_TOKEN: env.RUNTIME_TOKEN } };
    }
    return { kind: "owner-device" };
  }
  const account = enabledAccount(env, accountId);
  if (!account) return { kind: "denied" };
  return { kind: "runtime", accountId, runtime: { RUNTIME_URL: account.runtimeUrl, RUNTIME_TOKEN: account.runtimeToken } };
}

export function accountStillAuthorized(env: RouteEnv, accountId: unknown): boolean {
  return typeof accountId === "string" && routeForAccount(env, accountId).kind !== "denied";
}
