import type { DeviceToolCall, DeviceToolResult } from "./device-session.js";

/**
 * Which side answers a call when the relay has both a paired computer (the helper) and
 * its own built-in runtime (Moodle, the Union, recordings, timetable, public modules).
 *
 * The computer goes first when it is connected: it has no per-call limits, reads quizzes,
 * study spaces and recordings in full, and holds its own sign-ins. The Worker answers when
 * the computer is offline, too slow, or its sign-in has lapsed. connector_status and the
 * document cache are asked of both and combined, because each side has its own.
 */
export interface Sides {
  /** Is the helper connected right now? */
  computerOnline(): Promise<boolean>;
  /** Ask the helper. */
  computer(call: DeviceToolCall): Promise<DeviceToolResult>;
  /** Ask the Worker's built-in runtime; null means it has nothing for this call. */
  worker(call: DeviceToolCall): Promise<DeviceToolResult | null>;
}

/** How long the computer gets before the Worker answers instead, when the Worker could. */
export const COMPUTER_FIRST_DEADLINE_MS = 45_000;

const COMBINED_TOOLS = new Set(["connector_status", "document_cache_status", "document_search"]);

/** Errors that mean "the computer can't answer this now", not "this has no answer". */
const COMPUTER_UNAVAILABLE =
  /offline|deadline exceeded|disconnected|connection failed|failed to send|duplicate request|not approved|sign in again|signin (moodle|union|recordings)|not signed in|no longer authenticated|token (expired|was rejected)|rejected the connector/i;

export function computerUnavailable(error: string): boolean {
  return COMPUTER_UNAVAILABLE.test(error);
}

export async function route(call: DeviceToolCall, sides: Sides): Promise<DeviceToolResult> {
  const online = await sides.computerOnline();
  if (!online) {
    return (await sides.worker(call)) ?? (await sides.computer(call));
  }
  if (COMBINED_TOOLS.has(call.tool)) return await combined(call, sides);

  const fromComputer = await sides.computer({ ...call, deadlineMs: Math.min(call.deadlineMs, COMPUTER_FIRST_DEADLINE_MS) });
  if (fromComputer.ok || !computerUnavailable(fromComputer.error)) return fromComputer;
  const fromWorker = await sides.worker(call);
  if (!fromWorker) return fromComputer;
  if (fromWorker.ok) return fromWorker;
  return { ...fromComputer, error: `${fromComputer.error} The Worker couldn't answer instead: ${fromWorker.error}` };
}

async function combined(call: DeviceToolCall, sides: Sides): Promise<DeviceToolResult> {
  const [fromComputer, fromWorker] = await Promise.all([
    sides.computer({ ...call, deadlineMs: Math.min(call.deadlineMs, COMPUTER_FIRST_DEADLINE_MS) }),
    sides.worker(call),
  ]);
  if (!fromWorker) return fromComputer;
  const computer = parsed(fromComputer);
  const worker = parsed(fromWorker);

  if (call.tool === "document_search") {
    const limit = typeof call.arguments.limit === "number" ? call.arguments.limit : 8;
    return {
      type: "tool_result",
      requestId: call.requestId,
      ok: true,
      content: JSON.stringify(mergeSearches(computer, worker, limit), null, 2),
    };
  }
  return {
    type: "tool_result",
    requestId: call.requestId,
    ok: true,
    content: JSON.stringify({ computer, worker }, null, 2),
  };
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

/** One list of matches from both caches, best first; a file read on both sides appears once. */
export function mergeSearches(computer: unknown, worker: unknown, limit: number) {
  const sides = [["computer", computer], ["worker", worker]] as const;
  const best = new Map<string, SearchMatch & { cache: string }>();
  const errors: Record<string, string> = {};
  let cachedDocuments = 0;
  let query: string | undefined;
  for (const [cache, raw] of sides) {
    const answer = (raw ?? {}) as SearchAnswer;
    if (answer.error) errors[cache] = answer.error;
    cachedDocuments += typeof answer.cachedDocuments === "number" ? answer.cachedDocuments : 0;
    query ??= answer.query;
    for (const [index, match] of (Array.isArray(answer.matches) ? answer.matches : []).entries()) {
      const key = match.sourceKey ?? `${cache}:${index}`;
      const held = best.get(key);
      if (!held || (match.score ?? 0) > (held.score ?? 0)) best.set(key, { ...match, cache });
    }
  }
  const matches = [...best.values()].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, limit);
  return {
    ...(query === undefined ? {} : { query }),
    cachedDocuments,
    matches,
    ...(Object.keys(errors).length ? { errors } : {}),
    note: "Results from both the computer's cache and the Worker's; each match says which (cache). Scores from the two are comparable but not identical.",
  };
}
