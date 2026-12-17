/**
 * The ways to run the connector program. Each is a complete setup on its own;
 * the second adds to the first.
 *
 * 1. local  - "Just this computer". Assistants installed on this computer
 *             (Claude Desktop, Claude Code, Codex, Cursor...) start the
 *             connector themselves over stdio (`unicosm serve`).
 *             Every module works, including recordings and the Union, through
 *             a hidden browser on this computer. Nothing else is needed.
 *
 * 2. helper - "Web and phone too". Adds the relay, the student's own
 *             Cloudflare Worker (relay-worker/), which gives web and phone
 *             assistants (claude.ai, ChatGPT, the mobile apps) an address and
 *             handles their sign-in. A computer runs `unicosm helper`, which
 *             connects out to the relay and answers its calls with the same
 *             local connector. No inbound ports, no server. For "always on",
 *             run the helper on any machine that stays on (another computer,
 *             a Linux box).
 *
 * Without any computer, the relay Worker answers every tool itself
 * (relay-worker/src/builtin/); with a helper connected, the computer answers
 * first and the Worker takes over (relay-worker/src/routing.ts).
 */
export const RUN_MODES = ["local", "helper"] as const;
export type RunMode = (typeof RUN_MODES)[number];

export const RUN_MODE_SUMMARY: Record<RunMode, string> = {
  local: "Just this computer: assistants installed here start the connector themselves.",
  helper: "Web and phone assistants too, through your relay, while this computer (or another always-on machine running the helper) is on.",
};

export function configuredMode(env: NodeJS.ProcessEnv = process.env): RunMode {
  const raw = env.UNICOSM_MODE?.trim().toLowerCase();
  if (!raw) return "local";
  // "server" (0.4.x and earlier) is gone; the always-on way is now the helper on an always-on machine.
  if (raw === "server") return "helper";
  if ((RUN_MODES as readonly string[]).includes(raw)) return raw as RunMode;
  throw new Error(`UNICOSM_MODE must be one of ${RUN_MODES.join(", ")}.`);
}
