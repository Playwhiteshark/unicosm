import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

import WebSocket from "ws";

import { loadConfig } from "../config.js";
import { createRuntimeServer, HostedRuntime } from "./runtime-server.js";
import { FileStateStore } from "./state-store.js";

/**
 * Secret-free container smoke for the Cloud Run image (run under xvfb-run):
 * health endpoint, bearer enforcement, one stdio MCP tool call, and a remote
 * sign-in WebSocket that must reach "ready" and stream at least one frame.
 * No UCL account or provider state is involved.
 */
async function main(): Promise<void> {
  const token = crypto.randomBytes(32).toString("base64url");
  const config = loadConfig();
  const runtime = new HostedRuntime({
    runtimeToken: token,
    relayOrigin: "https://relay.invalid",
    store: new FileStateStore(path.join(os.tmpdir(), `ucl-smoke-${process.pid}.json`)),
    config,
    channel: config.moodle.browserChannel,
  });
  const server = createRuntimeServer(runtime, token);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const results: Record<string, boolean> = {};

  try {
    results.health = (await fetch(`${base}/healthz`)).ok;
    results.rejectsMissingBearer = (await fetch(`${base}/call`, { method: "POST", body: "{}" })).status === 401;

    const call = await fetch(`${base}/call`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "connector_status", arguments: {} }),
    });
    const callBody = await call.json() as { ok?: boolean };
    results.toolCall = callBody.ok === true;

    if (process.env.UCL_SMOKE_LIBRARY === "1") {
      // Public UCL Explore search through the pre-resolved pinned Primo MCP.
      const library = await fetch(`${base}/call`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ tool: "library_search", arguments: { query: "robotics", limit: 1 } }),
      });
      results.librarySearch = ((await library.json()) as { ok?: boolean }).ok === true;
    }

    const link = runtime.mintLink("moodle");
    const linkToken = new URL(link).hash.replace(/^#t=/, "");
    results.signinStream = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(`${base.replace("http", "ws")}/signin`, { headers: { Authorization: `Bearer ${token}` } });
      let ready = false;
      const timer = setTimeout(() => {
        socket.close();
        resolve(false);
      }, 90_000);
      socket.on("open", () => socket.send(JSON.stringify({ type: "auth", token: linkToken })));
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString()) as { type?: string };
        if (message.type === "ready") ready = true;
        if (message.type === "frame" && ready) {
          clearTimeout(timer);
          socket.close();
          resolve(true);
        }
        if (message.type === "error") {
          clearTimeout(timer);
          resolve(false);
        }
      });
      socket.on("error", () => resolve(false));
    });
  } finally {
    await runtime.close();
    server.close();
  }

  console.log(JSON.stringify(results, null, 2));
  if (!Object.values(results).every(Boolean)) process.exitCode = 1;
  // Give the closing browser a moment, then exit even if a handle lingers.
  setTimeout(() => process.exit(process.exitCode ?? 0), 2_000).unref();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
