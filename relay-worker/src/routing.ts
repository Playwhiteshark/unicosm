import type { DeviceToolCall, DeviceToolResult } from "./device-session.js";

/**
 * Which side answers a call when the relay has both a paired computer (the helper) and
 * its own built-in runtime (Moodle, the Union, recordings, timetable, public modules).
 *
 * The computer goes first when it is connected: it has no per-call limits, reads quizzes,
 * study spaces and recordings in full, and holds its own sign-ins. The Worker answers when
 * the computer is offline, too slow, or can't answer this call now (a lapsed sign-in, a
 * module it doesn't have, a file ID it didn't issue). connector_status and the document
 * cache are asked of both and combined, because each side has its own.
 */
export interface Sides {
  /** Is the helper connected right now? */
  computerOnline(): Promise<boolean>;
  /** Ask the helper. */
  computer(call: DeviceToolCall): Promise<DeviceToolResult>;
  /** Could the Worker answer at all (a university is set up in it)? Decides whether the computer gets a shorter deadline. */
  workerReady(): Promise<boolean>;
  /** Ask the Worker's built-in runtime; null means it has nothing for this call. */
  worker(call: DeviceToolCall): Promise<DeviceToolResult | null>;
}

/** How long the computer gets before the Worker answers instead, when the Worker could. */
export const COMPUTER_FIRST_DEADLINE_MS = 45_000;

const COMBINED_TOOLS = new Set(["connector_status", "document_cache_status", "document_search"]);
const TIMETABLE_TOOLS = new Set(["timetable_events", "timetable_next"]);

/**
 * Errors that mean "the computer can't answer this now", in the words the relay, the helper and
 * the local connector use (see tests/relay-routing.test.ts for each source). Anything else, such
 * as a wrong course ID, a bad input or a site's bot check, is the answer and stands.
 */
const COMPUTER_UNAVAILABLE = [
  /^Paired device /, // relay-worker/src/device-session.ts: offline, disconnected, connection failed
  /^Device response deadline exceeded/,
  /^Failed to send request to paired device/,
  /^Duplicate request is already pending/,
  /^Tool is not approved for assistant transport/, // the helper's allowlist (older helper)
  / is not switched on for this university\/profile\.$/, // the helper's module gate
  /run `unicosm signin (moodle|union|recordings)`/i, // a sign-in the computer lacks or lost
  /rejected the connector's Moodle app token/,
  /did not accept the connector's session/, // Panopto
  /(^|provider failed: )Unknown or expired fileId/, // the file was listed by the Worker
  /^Production MCP session is not connected/,
];

export function computerUnavailable(error: string): boolean {
  return COMPUTER_UNAVAILABLE.some((pattern) => pattern.test(error));
}

export async function route(call: DeviceToolCall, sides: Sides): Promise<DeviceToolResult> {
  const askComputer = (c: DeviceToolCall) => settle(c, () => sides.computer(c), "Paired device connection failed.");
  const askWorker = (c: DeviceToolCall) => settleOrNull(c, () => sides.worker(c));
  const online = await sides.computerOnline().catch(() => false);
  if (!online) return (await askWorker(call)) ?? (await askComputer(call));

  if (COMBINED_TOOLS.has(call.tool)) return await combined(call, askComputer, askWorker);

  // The shorter deadline only when the Worker could take over; otherwise the computer keeps the whole budget.
  const workerReady = await sides.workerReady().catch(() => false);
  const fromComputer = await askComputer(workerReady ? { ...call, deadlineMs: Math.min(call.deadlineMs, COMPUTER_FIRST_DEADLINE_MS) } : call);
  if (fromComputer.ok) {
    if (workerReady && TIMETABLE_TOOLS.has(call.tool) && calendarLinks(fromComputer) === 0) {
      // No calendar link on the computer: the Worker's, if it has one, is the better answer.
      const fromWorker = await askWorker(call);
      if (fromWorker?.ok && (calendarLinks(fromWorker) ?? 0) > 0) return fromWorker;
    }
    return fromComputer;
  }
  if (!workerReady || !computerUnavailable(fromComputer.error)) return fromComputer;
  const fromWorker = await askWorker(call);
  if (!fromWorker) return fromComputer;
  if (fromWorker.ok) return fromWorker;
  return { ...fromComputer, error: `${fromComputer.error} The Worker couldn't answer instead: ${fromWorker.error}` };
}

/** A side that throws (a Durable Object or provider error) becomes a failure, so the other side still counts. */
async function settle(call: DeviceToolCall, ask: () => Promise<DeviceToolResult>, fallback: string): Promise<DeviceToolResult> {
  try {
    return await ask();
  } catch (error) {
    return failure(call, describe(error) ?? fallback);
  }
}

async function settleOrNull(call: DeviceToolCall, ask: () => Promise<DeviceToolResult | null>): Promise<DeviceToolResult | null> {
  try {
    return await ask();
  } catch (error) {
    return failure(call, `The Worker hit an error: ${describe(error) ?? "unknown error"}`);
  }
}

/** An error's message, on one line, without query strings (where signed or token-bearing URLs keep their secrets). */
function describe(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : undefined;
  return message?.replace(/\?\S*/g, "").replace(/\s+/g, " ").trim().slice(0, 500) || undefined;
}

function failure(call: DeviceToolCall, error: string): DeviceToolResult {
  return { type: "tool_result", requestId: call.requestId, ok: false, error };
}

function calendarLinks(result: DeviceToolResult): number | undefined {
  if (!result.ok) return undefined;
  try {
    const value = (JSON.parse(result.content) as { calendarLinks?: unknown }).calendarLinks;
    return typeof value === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

async function combined(
  call: DeviceToolCall,
  askComputer: (c: DeviceToolCall) => Promise<DeviceToolResult>,
  askWorker: (c: DeviceToolCall) => Promise<DeviceToolResult | null>,
): Promise<DeviceToolResult> {
  const limit = typeof call.arguments.limit === "number" ? call.arguments.limit : 8;
  // Search each cache more deeply than asked, so one long file on one side can't crowd the other out.
  const asked = call.tool === "document_search" ? { ...call, arguments: { ...call.arguments, limit: Math.min(20, limit * 3) } } : call;
  const [fromComputer, fromWorker] = await Promise.all([
    askComputer({ ...asked, deadlineMs: Math.min(call.deadlineMs, COMPUTER_FIRST_DEADLINE_MS) }),
    askWorker(asked),
  ]);
  if (!fromWorker) return fromComputer;
  if (!fromComputer.ok && !fromWorker.ok) {
    return failure(call, `The computer: ${fromComputer.error} The Worker: ${fromWorker.error}`);
  }
  const computer = parsed(fromComputer);
  const worker = parsed(fromWorker);
  const content = call.tool === "document_search" ? mergeSearches(computer, worker, limit) : { computer, worker };
  return { type: "tool_result", requestId: call.requestId, ok: true, content: JSON.stringify(content, null, 2) };
}

/** A side's answer as an object: its JSON, its text, or its error. */
function parsed(result: DeviceToolResult): unknown {
  if (!result.ok) return { error: result.error };
  try {
    return JSON.parse(result.content);
  } catch {
    return { text: result.content };
  }
}

interface SearchMatch {
  score?: number;
  sourceKey?: string;
  [key: string]: unknown;
}

interface SearchAnswer {
  query?: string;
  cachedDocuments?: number;
  matches?: SearchMatch[];
  error?: string;
}

/**
 * The same file's identity on both sides. The Worker adds the file's path inside the activity
 * (":file:notes.pdf"); the computer names the activity. Within one side, keys are used as they are.
 */
function documentKey(sourceKey: string): string {
  return sourceKey.replace(/:file:.*$/, "");
}

/**
 * One list from both caches. The two score differently (the computer's own BM25, the Worker's
 * SQLite FTS5), so matches are merged by rank, not score (reciprocal rank fusion): each side's
 * best match first, then the next of each. A document appears once, at its better rank.
 */
export function mergeSearches(computer: unknown, worker: unknown, limit: number) {
  const ranked: Array<SearchMatch & { cache: string; fused: number }> = [];
  const errors: Record<string, string> = {};
  let cachedDocuments = 0;
  let query: string | undefined;
  for (const [cache, raw] of [["computer", computer], ["worker", worker]] as const) {
    const answer = (raw ?? {}) as SearchAnswer;
    if (answer.error) errors[cache] = answer.error;
    cachedDocuments += typeof answer.cachedDocuments === "number" ? answer.cachedDocuments : 0;
    query ??= answer.query;
    const seen = new Set<string>();
    let rank = 0;
    const matches = Array.isArray(answer.matches) ? [...answer.matches].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)) : [];
    for (const [index, match] of matches.entries()) {
      // Best passage per document on this side.
      const key = match.sourceKey ?? `${cache}:${index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ranked.push({ ...match, cache, fused: 1 / (60 + rank) });
      rank += 1;
    }
  }
  const best = new Map<string, (typeof ranked)[number]>();
  for (const [index, match] of ranked.entries()) {
    const key = match.sourceKey ? documentKey(match.sourceKey) : `#${index}`;
    const held = best.get(key);
    // The same file read on both sides: keep one, but two files of one Worker folder stay apart.
    const sameFile = held && (held.cache !== match.cache || held.sourceKey === match.sourceKey);
    if (!held) best.set(key, match);
    else if (sameFile && match.fused > held.fused) best.set(key, match);
    else if (!sameFile) best.set(`${key}#${index}`, match);
  }
  const matches = [...best.values()]
    .sort((a, b) => b.fused - a.fused || (a.cache === "computer" ? -1 : 1))
    .slice(0, limit)
    .map(({ fused: _fused, ...match }) => match);
  return {
    ...(query === undefined ? {} : { query }),
    cachedDocuments,
    matches,
    ...(Object.keys(errors).length ? { errors } : {}),
    note: "Results from both the computer's cache and the Worker's, merged by rank; each match says which (cache). Scores from the two caches aren't comparable.",
  };
}
