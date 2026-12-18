/** Moodle's public site settings for the mobile app: answers without signing in, and only when the Moodle app is allowed. */
import { WS_USER_AGENT } from "../moodle/ws-client.js";

export interface MoodlePublicConfig {
  wwwroot?: string;
  launchurl?: string;
  sitename?: string;
  typeoflogin?: number;
}

export async function moodlePublicConfig(siteUrl: string, fetchImpl: typeof fetch = fetch): Promise<MoodlePublicConfig | undefined> {
  try {
    const response = await fetchImpl(`${siteUrl}/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": WS_USER_AGENT },
      body: JSON.stringify([{ index: 0, methodname: "tool_mobile_get_public_config", args: {} }]),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return undefined;
    const json = (await response.json()) as Array<{ error: boolean; data?: MoodlePublicConfig }>;
    return json?.[0]?.error === false ? json[0].data : undefined;
  } catch {
    return undefined;
  }
}

export type MoodleSiteCheck =
  | { status: "app-allowed"; config: MoodlePublicConfig }
  | { status: "bot-check" }
  | { status: "not-confirmed"; detail: string };

/**
 * Check an address is a Moodle that allows the Moodle app. A bot check (Cloudflare's "Just a moment")
 * isn't a no: the sign-in runs in a real browser, which passes it, so callers should carry on.
 */
export async function checkMoodleSite(siteUrl: string, fetchImpl: typeof fetch = fetch): Promise<MoodleSiteCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`${siteUrl}/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": WS_USER_AGENT },
      body: JSON.stringify([{ index: 0, methodname: "tool_mobile_get_public_config", args: {} }]),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { status: "not-confirmed", detail: "the address didn't answer" };
  }
  const text = await response.text().catch(() => "");
  if (response.headers.get("cf-mitigated") === "challenge" || /<title>Just a moment\.\.\.<\/title>|challenge-platform/i.test(text)) return { status: "bot-check" };
  try {
    const json = JSON.parse(text) as Array<{ error: boolean; data?: MoodlePublicConfig; exception?: { errorcode?: string } }>;
    if (json?.[0]?.error === false && json[0].data) return { status: "app-allowed", config: json[0].data };
    return { status: "not-confirmed", detail: json?.[0]?.exception?.errorcode ? `Moodle answered ${json[0].exception.errorcode} (the Moodle app may be switched off)` : "it answered, but not as Moodle's app service" };
  } catch {
    return { status: "not-confirmed", detail: `it answered with HTTP ${response.status}, not as a Moodle site` };
  }
}
