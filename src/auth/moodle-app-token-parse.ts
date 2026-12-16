import { createHash } from "node:crypto";

import type { MoodleAppTokenFile } from "../config.js";

export interface LaunchTokens {
  token: string;
  privateToken?: string;
  signature: string;
}

/**
 * Moodle's app-launch page for one sign-in request. confirmed=1 makes
 * launch.php render its "open the app" page (a#launchapp) on every platform,
 * not only on phones, so there is always a link to read.
 */
export function appLaunchUrl(siteUrl: string, passport: string, launchUrl?: string): string {
  const base = launchUrl ?? `${siteUrl.replace(/\/+$/, "")}/admin/tool/mobile/launch.php`;
  return `${base}?service=moodle_mobile_app&passport=${encodeURIComponent(passport)}&urlscheme=moodlemobile&confirmed=1`;
}

/** Web and file schemes are never an app-launch link, even if followed by `token=`. */
const NOT_APP_SCHEMES = new Set(["http", "https", "ws", "wss", "ftp", "file"]);

/**
 * Is this Moodle's final app-launch link, `<scheme>://token=<base64>`?
 * The scheme is `moodlemobile` unless the site sets `forcedurlscheme` (a
 * university's own branded Moodle app), in which case launch.php uses that
 * scheme instead of the one requested. Any URL scheme is accepted except
 * web and file schemes.
 */
export function isAppLaunchLink(value: string): boolean {
  const scheme = value.trim().match(/^([a-z][a-z0-9+.-]*):\/\/token=/i)?.[1];
  return scheme !== undefined && !NOT_APP_SCHEMES.has(scheme.toLowerCase());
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

/**
 * What `signin moodle` writes to the token file: the web-service token only.
 * Moodle's privatetoken is never stored, even when the sign-in returned one.
 */
export function savedTokenFile(siteUrl: string, token: string, now = new Date()): MoodleAppTokenFile {
  return { version: 1, siteUrl, token, obtainedAt: now.toISOString() };
}
