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

const ALLOWED_SUFFIXES = [
  "ucl.ac.uk",
  "panopto.eu",
  "studentsunionucl.org",
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
  "msauth.net",
  "msftauth.net",
  "msauthimages.net",
  "microsoftazuread-sso.com",
  "challenges.cloudflare.com",
] as const;

const ALLOWED_EXACT_HOSTS = new Set([
  "ucl-eu-west-2-moodle-sitedata.s3.eu-west-2.amazonaws.com",
]);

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
const ROUTE_VIA_HOME_SUFFIXES = [
  "ucl.ac.uk",
  "studentsunionucl.org",
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
  "microsoftazuread-sso.com",
  "challenges.cloudflare.com",
] as const;

export function egressRouteViaHome(host: string, port: number): boolean {
  if (!egressHostAllowed(host, port)) return false;
  const normalized = host.trim().toLowerCase().replace(/\.$/, "");
  return ROUTE_VIA_HOME_SUFFIXES.some((suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`));
}

export function egressHostAllowed(host: string, port: number): boolean {
  if (port !== 443) return false;
  const normalized = host.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized || normalized.includes(":")) return false;
  if (ALLOWED_EXACT_HOSTS.has(normalized)) return true;
  return ALLOWED_SUFFIXES.some((suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`));
}

function isFrameType(value: number): value is EgressFrameType {
  return value >= EGRESS_FRAME_TYPE.OPEN && value <= EGRESS_FRAME_TYPE.CLOSE;
}
