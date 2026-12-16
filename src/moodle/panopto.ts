/**
 * Pure helpers for UCL's Panopto lecture recordings, reached through the
 * Moodle "Panopto course embed" (LTI launch with the Moodle session).
 */

export interface PanoptoSessionRow {
  DeliveryID?: unknown;
  SessionName?: unknown;
  StartTime?: unknown;
  Duration?: unknown;
  HasCaptions?: unknown;
}

export interface RecordingSummary {
  recordingId: string;
  title: string;
  recordedAt?: string;
  durationMinutes?: number;
  /** Panopto's own flag; automatic transcripts often exist even when this is false. */
  hasCaptions: boolean;
}

export interface PanoptoListFrameInfo {
  origin: string;
  folderId: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPanoptoId(value: string): boolean {
  return GUID.test(value);
}

/** Panopto hosts only: the embed's list frame must live on one of these. */
export function isPanoptoHost(hostname: string): boolean {
  return /(^|\.)panopto\.(eu|com)$/i.test(hostname);
}

/** Accept only the Panopto session-list frame and extract its course folder. */
export function panoptoListFrameInfo(value: string): PanoptoListFrameInfo | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !isPanoptoHost(url.hostname)) return undefined;
    if (!/\/Panopto\/Pages\/Sessions\/List\.aspx\/?$/i.test(url.pathname)) return undefined;
    const decoded = decodeURIComponent(`${url.search}${url.hash}`);
    const folderId = decoded.match(/folderID\s*=\s*"?([0-9a-f-]{36})/i)?.[1];
    if (!folderId || !isPanoptoId(folderId)) return undefined;
    return { origin: url.origin, folderId: folderId.toLowerCase() };
  } catch {
    return undefined;
  }
}

/**
 * Join (or start) the shared job for `key`, but wait at most `waitMs`. On
 * timeout the job keeps running and stays joinable, so a retried call picks up
 * its progress; the job is forgotten once it settles.
 */
export async function joinWithSoftDeadline<K, T>(
  jobs: Map<K, Promise<T>>,
  key: K,
  start: () => Promise<T>,
  waitMs: number,
  timeoutMessage: string,
  maxJobMs = 120_000,
): Promise<T> {
  let job = jobs.get(key);
  if (!job) {
    // Bound the job's lifetime: a job stuck on a dropped connection must not
    // keep every later call joining it forever.
    let jobTimer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<never>((_, reject) => {
      jobTimer = setTimeout(
        () => reject(new Error("The previous attempt stalled and was abandoned; call the same tool again to retry.")),
        maxJobMs,
      );
      jobTimer.unref?.();
    });
    const started: Promise<T> = Promise.race([start(), expiry]).finally(() => {
      if (jobTimer) clearTimeout(jobTimer);
      if (jobs.get(key) === started) jobs.delete(key);
    });
    started.catch(() => undefined); // the starting caller may already have given up
    jobs.set(key, started);
    job = started;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), Math.max(0, waitMs));
  });
  try {
    return await Promise.race([job, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Panopto's WCF JSON dates look like "/Date(1795165202333)/". */
export function panoptoDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.match(/\/Date\((-?\d+)(?:[+-]\d{4})?\)\//);
  if (!match?.[1]) return undefined;
  const date = new Date(Number(match[1]));
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function summarizeSessions(rows: PanoptoSessionRow[]): RecordingSummary[] {
  const recordings: RecordingSummary[] = [];
  for (const row of rows) {
    if (typeof row.DeliveryID !== "string" || !isPanoptoId(row.DeliveryID)) continue;
    const recordedAt = panoptoDate(row.StartTime);
    const seconds = typeof row.Duration === "number" && Number.isFinite(row.Duration) ? row.Duration : undefined;
    recordings.push({
      recordingId: row.DeliveryID.toLowerCase(),
      title: typeof row.SessionName === "string" ? row.SessionName : "Untitled recording",
      ...(recordedAt ? { recordedAt } : {}),
      ...(seconds !== undefined ? { durationMinutes: Math.round(seconds / 60) } : {}),
      hasCaptions: row.HasCaptions === true,
    });
  }
  return recordings;
}

/**
 * Turn Panopto's SRT captions into compact timestamped lines, merging
 * consecutive cues from the same speaker so a 2-hour lecture stays readable.
 */
export function srtToTranscript(srt: string): { text: string; cueCount: number } {
  const blocks = srt.replace(/\r/g, "").split(/\n{2,}/);
  const lines: string[] = [];
  let cueCount = 0;
  let current: { start: string; speaker: string; words: string[] } | undefined;

  const flush = () => {
    if (!current || current.words.length === 0) return;
    const speaker = current.speaker ? `${current.speaker}: ` : "";
    lines.push(`[${current.start}] ${speaker}${current.words.join(" ")}`);
  };

  for (const block of blocks) {
    const parts = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const timeIndex = parts.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) continue;
    const start = (parts[timeIndex] ?? "").split("-->")[0]?.trim().replace(/,\d+$/, "") ?? "";
    let text = parts.slice(timeIndex + 1).join(" ").trim();
    if (!text) continue;
    cueCount += 1;
    let speaker = "";
    // Only "Speaker <n>" or an ALL-CAPS name ("DR SMITH:") is a label; "Note:" or "Step 1:" is speech.
    const speakerMatch = text.match(/^(Speaker \d+|\p{Lu}[\p{Lu} .'-]{0,38}[\p{Lu}.]):\s+/u);
    if (speakerMatch?.[1]) {
      speaker = speakerMatch[1];
      text = text.slice(speakerMatch[0].length);
    }
    // Start a new paragraph on a speaker change or roughly every minute.
    const sameSpeaker = current && (speaker === "" || speaker === current.speaker);
    if (current && sameSpeaker && minutesOf(start) === minutesOf(current.start)) {
      current.words.push(text);
    } else {
      flush();
      current = { start, speaker: speaker || current?.speaker || "", words: [text] };
    }
  }
  flush();
  return { text: lines.join("\n"), cueCount };
}

function minutesOf(timestamp: string): string {
  return timestamp.slice(0, 5);
}
