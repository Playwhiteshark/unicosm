export const EGRESS_FRAME_TYPE = {
  OPEN: 1,
  OPEN_OK: 2,
  OPEN_FAIL: 3,
  DATA: 4,
  CLOSE: 5,
} as const;

export type EgressFrameType = (typeof EGRESS_FRAME_TYPE)[keyof typeof EGRESS_FRAME_TYPE];

export type EgressFrame = {
  type: EgressFrameType;
  streamId: number;
  payload: Uint8Array;
};

export const CLIENT_STREAM_ID_MIN = 1;
export const CLIENT_STREAM_ID_MAX = 0x7fff_ffff;

const HEADER_BYTES = 5;
const UTF8_ENCODER = new TextEncoder();

/**
 * The university's own sites. Default: UCL. Another university sets
 * STUDY_CONNECTOR_EGRESS_HOSTS to its domains (comma-separated; a domain
 * covers its subdomains). The home agent (deploy/pi-egress) keeps its own copy
 * of this list and must be given the same domains.
 */
export const DEFAULT_INSTITUTION_HOSTS = ["ucl.ac.uk", "panopto.eu", "studentsunionucl.org"] as const;
const DEFAULT_INSTITUTION_EXACT_HOSTS = ["ucl-eu-west-2-moodle-sitedata.s3.eu-west-2.amazonaws.com"] as const;

// The relay Worker imports this file too, where `process` may not exist.
const processEnv = (): Record<string, string | undefined> =>
  (typeof process === "undefined" ? {} : process.env);

export function institutionHosts(env: Record<string, string | undefined> = processEnv()): string[] {
  const configured = env.STUDY_CONNECTOR_EGRESS_HOSTS?.split(",").map((host) => host.trim().toLowerCase().replace(/^\.+|\.+$/g, "")).filter(Boolean);
  return configured?.length ? configured : [...DEFAULT_INSTITUTION_HOSTS];
}

function usesDefaultInstitution(env: Record<string, string | undefined> = processEnv()): boolean {
  return !env.STUDY_CONNECTOR_EGRESS_HOSTS?.trim();
}

/** Shared sign-in and bot-check hosts any Microsoft-signed-in university needs. */
const SIGN_IN_SUFFIXES = [
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
  "msauth.net",
  "msftauth.net",
  "msauthimages.net",
  "microsoftazuread-sso.com",
  "challenges.cloudflare.com",
] as const;

export function encodeEgressFrame(
  type: EgressFrameType,
  streamId: number,
  payload: Uint8Array | string = new Uint8Array(),
): Uint8Array {
  if (!isFrameType(type)) throw new Error(`Unknown egress frame type: ${type}.`);
  if (!Number.isInteger(streamId) || streamId < 0 || streamId > 0xffff_ffff) {
    throw new Error("Egress streamId must be a uint32.");
  }
  const body = typeof payload === "string" ? UTF8_ENCODER.encode(payload) : payload;
  const frame = new Uint8Array(HEADER_BYTES + body.byteLength);
  frame[0] = type;
  new DataView(frame.buffer).setUint32(1, streamId, false);
  frame.set(body, HEADER_BYTES);
  return frame;
}

export function decodeEgressFrame(data: ArrayBuffer | ArrayBufferView): EgressFrame {
  const bytes = data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.byteLength < HEADER_BYTES) throw new Error("Egress frame is shorter than its header.");
  const type = bytes[0]!;
  if (!isFrameType(type)) throw new Error(`Unknown egress frame type: ${String(type)}.`);
  return {
    type,
    streamId: new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES).getUint32(1, false),
    payload: bytes.slice(HEADER_BYTES),
  };
}

/**
 * Hosts the cloud runtime actually sends through the home agent: the ones
 * behind UCL's Cloudflare or tied to the sign-in location. Panopto's CDN and
 * Moodle's S3 file storage are not challenged and are bulky, so they go direct
 * (the agent still permits them, for compatibility).
 */
const ROUTE_VIA_HOME_SIGN_IN = [
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
  "microsoftazuread-sso.com",
  "challenges.cloudflare.com",
] as const;

function matches(host: string, suffixes: readonly string[]): boolean {
  return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export function egressRouteViaHome(host: string, port: number): boolean {
  if (!egressHostAllowed(host, port)) return false;
  const normalized = host.trim().toLowerCase().replace(/\.$/, "");
  if (matches(normalized, ROUTE_VIA_HOME_SIGN_IN)) return true;
  // Panopto's CDN is bulky and unchallenged; with the default (UCL) list it goes direct.
  const institution = institutionHosts().filter((suffix) => !(usesDefaultInstitution() && suffix === "panopto.eu"));
  return matches(normalized, institution);
}

export function egressHostAllowed(host: string, port: number): boolean {
  if (port !== 443) return false;
  const normalized = host.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized || normalized.includes(":")) return false;
  if (usesDefaultInstitution() && (DEFAULT_INSTITUTION_EXACT_HOSTS as readonly string[]).includes(normalized)) return true;
  return matches(normalized, SIGN_IN_SUFFIXES) || matches(normalized, institutionHosts());
}

function isFrameType(value: number): value is EgressFrameType {
  return value >= EGRESS_FRAME_TYPE.OPEN && value <= EGRESS_FRAME_TYPE.CLOSE;
}
