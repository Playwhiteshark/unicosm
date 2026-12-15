/**
 * The three ways to run the connector. Each is a complete setup on its own;
 * each later one adds to the one before.
 *
 * 1. local  - "Just this computer". Assistants installed on this computer
 *             (Claude Desktop, Claude Code, Codex, Cursor...) start the
 *             connector themselves over stdio (`study-connector serve`).
 *             Every module works, including recordings and the Union, through
 *             a hidden browser on this computer. Nothing else is needed.
 *
 * 2. helper - "Web and phone while this computer is on". Adds the relay, our
 *             Cloudflare Worker (relay-worker/), which gives web and phone
 *             assistants (claude.ai, ChatGPT, the mobile apps) an address and
 *             handles their sign-in. This computer runs `study-connector
 *             helper`, which connects out to the relay and answers its calls
 *             with the same local connector. No inbound ports, no server.
 *
 * 3. server - "Always on". The same relay, but calls go to a computer that is
 *             always on instead of this one. Two shapes:
 *               - run `study-connector helper` on any always-on machine
 *                 (Dockerfile.hosted: a home server, a Pi, a rented box);
 *               - or run `study-connector server` behind HTTPS
 *                 (Dockerfile.cloudrun), which adds remote sign-in links
 *                 so UCL sign-ins can be renewed from a phone.
 *             How you get that machine is up to you; deploy/ holds worked
 *             examples (Google Cloud Run, a Raspberry Pi), not requirements.
 */
export const RUN_MODES = ["local", "helper", "server"] as const;
export type RunMode = (typeof RUN_MODES)[number];

export const RUN_MODE_SUMMARY: Record<RunMode, string> = {
  local: "Just this computer: assistants installed here start the connector themselves.",
  helper: "Web and phone assistants too, while this computer is on (relay + helper on this computer).",
  server: "Always on: the relay sends calls to an always-on machine instead of this computer.",
};

export function configuredMode(env: NodeJS.ProcessEnv = process.env): RunMode {
  const raw = env.STUDY_CONNECTOR_MODE?.trim().toLowerCase();
  if (!raw) return "local";
  if ((RUN_MODES as readonly string[]).includes(raw)) return raw as RunMode;
  throw new Error(`STUDY_CONNECTOR_MODE must be one of ${RUN_MODES.join(", ")}.`);
}
