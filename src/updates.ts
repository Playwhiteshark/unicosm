/**
 * "Is there a newer Unicosm?" for connector_status and the Worker's /setup
 * page. Unicosm never updates itself: a copy deployed with the Deploy button
 * and an npm install both stay on their version until the student updates
 * them. This only tells them, because a release may carry security fixes.
 *
 * It asks github.com which release is the latest (one request, read from the
 * redirect of /releases/latest, so no API rate limit applies) and remembers
 * the answer for 12 hours. Any failure means "don't know", never an error.
 * Runs on Node and in the Worker (fetch only). UNICOSM_UPDATE_CHECK=off (a
 * setting on a computer, a Worker variable on Cloudflare) turns it off.
 */

export const UPSTREAM_REPOSITORY = "Playwhiteshark/unicosm";
const TTL_MS = 12 * 60 * 60_000;
/** After a failed check (offline, GitHub busy), ask again sooner. */
const RETRY_MS = 60 * 60_000;
const TIMEOUT_MS = 3_000;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Negative when a is older than b, 0 when equal, positive when newer; null when either isn't a version. */
export function compareVersions(a: string, b: string): number | null {
  const x = VERSION.exec(a.trim());
  const y = VERSION.exec(b.trim());
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(x[i]) - Number(y[i]);
    if (diff !== 0) return diff;
  }
  // A pre-release (1.0.0-beta) comes before its release (1.0.0).
  if (x[4] && !y[4]) return -1;
  if (!x[4] && y[4]) return 1;
  if (!x[4] || !y[4]) return 0;
  // Semver: compare dot-separated parts, numbers numerically and below words (rc.2 < rc.10 < rc.a).
  const p = x[4].split(".");
  const q = y[4].split(".");
  for (let i = 0; i < Math.max(p.length, q.length); i += 1) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    const m = /^\d+$/.test(p[i]!);
    const n = /^\d+$/.test(q[i]!);
    if (m && n) {
      const diff = Number(p[i]) - Number(q[i]);
      if (diff !== 0) return diff;
    } else if (m !== n) {
      return m ? -1 : 1;
    } else if (p[i] !== q[i]) {
      return p[i]! < q[i]! ? -1 : 1;
    }
  }
  return 0;
}

let memo: { at: number; repository: string; version: string | null } | undefined;

/** The latest release's version ("0.4.0"), or null when it can't be told. */
export async function latestReleaseVersion(options: { repository?: string; fetchImpl?: FetchLike; now?: () => number } = {}): Promise<string | null> {
  const repository = options.repository ?? UPSTREAM_REPOSITORY;
  const now = options.now?.() ?? Date.now();
  if (memo && memo.repository === repository && now - memo.at < (memo.version ? TTL_MS : RETRY_MS)) return memo.version;
  let version: string | null = null;
  try {
    const response = await (options.fetchImpl ?? fetch)(`https://github.com/${repository}/releases/latest`, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": "Unicosm update check" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const tag = /\/releases\/tag\/([^/?#]+)$/.exec(response.headers.get("location") ?? "")?.[1];
    const decoded = tag ? decodeURIComponent(tag) : "";
    if (response.status >= 300 && response.status < 400 && VERSION.test(decoded)) version = decoded.replace(/^v/, "");
  } catch {
    version = null;
  }
  memo = { at: now, repository, version };
  return version;
}

/** Forget the remembered answer (tests). */
export function resetUpdateCheck(): void {
  memo = undefined;
}

export type UpdateRuntime = "worker" | "computer" | "extension";

const HOW_TO_UPDATE: Record<UpdateRuntime, string> = {
  worker: "To update a Worker made with the Deploy to Cloudflare button: on GitHub, open your copy of Unicosm, then Actions, then Update Unicosm, then Run workflow; Cloudflare redeploys it and sign-ins stay. A relay set up with `unicosm setup relay` updates from the computer: update Unicosm there, then run `unicosm setup relay` again.",
  computer: "To update, run `npx -y unicosm-mcp@latest setup` (it points your assistants at the new version; or `npm install -g unicosm-mcp@latest` if you installed it that way), then restart your assistant.",
  extension: `To update the Claude Desktop extension, download https://github.com/${UPSTREAM_REPOSITORY}/releases/latest/download/unicosm.mcpb, open it and install it over this one. Settings and sign-ins stay.`,
};

/** The status fields: the running version, and an update notice when a newer release exists. */
export async function versionStatus(current: string, runtime: UpdateRuntime, options: Parameters<typeof latestReleaseVersion>[0] & { check?: string | undefined } = {}): Promise<{ version: string; update?: string }> {
  if (/^(off|false|0|no)$/i.test(options.check?.trim() ?? "")) return { version: current };
  const latest = await latestReleaseVersion(options);
  const order = latest ? compareVersions(latest, current) : null;
  if (!latest || order === null || order <= 0) return { version: current };
  return {
    version: current,
    update: `Unicosm ${latest} is available; this ${runtime === "worker" ? "Worker" : "computer"} runs ${current}. Releases can include security fixes, so tell the student. ${HOW_TO_UPDATE[runtime]}`,
  };
}
