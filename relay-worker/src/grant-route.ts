import { REVIEWER_ACCOUNT_ID } from "./reviewer-demo.js";

export type GrantRoute =
  | { kind: "reviewer" }
  | { kind: "owner-device" }
  | { kind: "denied" };

type RouteEnv = { DEV_ACCOUNT_ID: string };

/**
 * Resolve where an authenticated grant's calls go. The account ID comes only
 * from the OAuth grant props bound at authorization time, never from tool
 * arguments or client headers. A relay serves one student: the owner
 * (DEV_ACCOUNT_ID) and the reviewer demo are the only accounts. Any other ID,
 * for example a grant issued before a relay was reconfigured, is denied.
 * The owner's calls go to the paired helper and the Worker (routing.ts).
 */
export function routeForGrant(env: RouteEnv, accountId: string | null): GrantRoute {
  if (!accountId) return { kind: "denied" };
  if (accountId === REVIEWER_ACCOUNT_ID) return { kind: "reviewer" };
  if (accountId !== env.DEV_ACCOUNT_ID) return { kind: "denied" };
  return { kind: "owner-device" };
}

/** Whether a grant may still refresh its access token. */
export function grantStillAuthorized(env: RouteEnv, accountId: unknown): boolean {
  return typeof accountId === "string" && routeForGrant(env, accountId).kind !== "denied";
}
