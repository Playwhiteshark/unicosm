import { createHash } from "node:crypto";

export interface LaunchTokens {
  token: string;
  privateToken?: string;
  signature: string;
}

/**
 * The Moodle app login ends with a redirect to
 *   <scheme>://token=<base64("signature:::token[:::privatetoken]")>
 * where signature = md5(siteUrl + passport). Accepts the whole redirect URL,
 * just the base64 part, or a bare 32-character token.
 */
export function parseLaunchValue(value: string): LaunchTokens | { token: string } {
  const trimmed = value.trim();
  if (/^[a-f0-9]{32}$/i.test(trimmed)) return { token: trimmed };
  const match = trimmed.match(/token=([^&\s#]+)/);
  const encoded = decodeURIComponent(match?.[1] ?? trimmed);
  let decoded: string;
  try {
    decoded = Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  } catch {
    throw new Error("Could not read the token value.");
  }
  const parts = decoded.split(":::");
  const [signature, token, privateToken] = parts;
  if (!signature || !token || !/^[A-Za-z0-9]+$/.test(token)) {
    throw new Error("That does not look like a Moodle app token or login redirect.");
  }
  return privateToken ? { signature, token, privateToken } : { signature, token };
}

/** Check the redirect really answers our own login request (passport) for this site. */
export function signatureMatches(signature: string, siteUrl: string, passport: string): boolean {
  const variants = new Set([siteUrl, siteUrl.replace(/\/$/, ""), `${siteUrl.replace(/\/$/, "")}/`]);
  for (const v of variants) {
    if (createHash("md5").update(v + passport).digest("hex") === signature.toLowerCase()) return true;
  }
  return false;
}
