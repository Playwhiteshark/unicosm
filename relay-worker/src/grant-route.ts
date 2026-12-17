import { cloudRuntimeConfigured, type CloudRuntimeTarget } from "./cloud-runtime.js";
import { REVIEWER_ACCOUNT_ID } from "./reviewer-demo.js";

export type GrantRoute =
  | { kind: "reviewer" }
  | { kind: "owner-device" }
  | { kind: "owner-runtime"; runtime: CloudRuntimeTarget }
  | { kind: "denied" };

type RouteEnv = { DEV_ACCOUNT_ID: string; RUNTIME_URL?: string; RUNTIME_TOKEN?: string };

/**
 * Resolve where an authenticated grant's calls go. The account ID comes only
 * from the OAuth grant props bound at authorization time, never from tool
 * arguments or client headers. A relay serves one student: the owner
 * (DEV_ACCOUNT_ID) and the reviewer demo are the only accounts. Any other ID,
 * for example a grant issued before a relay was reconfigured, is denied.
 */
export function routeForGrant(env: RouteEnv, accountId: string | null): GrantRoute {
  if (!accountId) return { kind: "denied" };
  if (accountId === REVIEWER_ACCOUNT_ID) return { kind: "reviewer" };
  if (accountId !== env.DEV_ACCOUNT_ID) return { kind: "denied" };
  if (cloudRuntimeConfigured(env)) {
    return { kind: "owner-runtime", runtime: { RUNTIME_URL: env.RUNTIME_URL, RUNTIME_TOKEN: env.RUNTIME_TOKEN } };
  }
  return { kind: "owner-device" };
}

/** Whether a grant may still refresh its access token. */
export function grantStillAuthorized(env: RouteEnv, accountId: unknown): boolean {
  return typeof accountId === "string" && routeForGrant(env, accountId).kind !== "denied";
}
