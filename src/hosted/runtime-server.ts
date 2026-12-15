import "../load-settings.js";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { WebSocketServer, type WebSocket } from "ws";

import { loadConfig, type AppConfig } from "../config.js";
import { ProductionMcpSession } from "../chatgpt/production-mcp-session.js";
import { browserStorageStatePath } from "../moodle/browser-state.js";
import { unionStorageStatePath } from "../union/browser-state.js";
import { providerCookieHosts, silentRefresh, type HostedSites } from "./browser-auth.js";
import { EgressSocksServer } from "./egress-socks.js";
import { RemoteSigninSession } from "./remote-signin.js";
import {
  mintSigninToken,
  SIGNIN_PATH_PATTERN,
  signinKey,
  signinLink,
  verifySigninToken,
  type SigninProvider,
} from "./signin-token.js";
import {
  describeHostedState,
  parseHostedState,
  replaceHostCookies,
  mergeHostedState,
  stateStoreFromEnv,
  type HostedBrowserState,
  type StateStore,
} from "./state-store.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_ERROR_CHARS = 900;
const REFRESH_COOLDOWN_MS = 2 * 60_000;

const MOODLE_AUTH_ERROR = /moodle is not authenticated locally|moodle browser session is not (authenticated|usable)|no ucl moodle browser authentication state|session may have expired/i;
const UNION_AUTH_ERROR = /students' union ucl is not authenticated|students' union browser session (is no longer authenticated|left the union host|could not confirm)/i;

export function authProviderForError(tool: string, message: string): SigninProvider | null {
  if ((tool.startsWith("moodle_") || tool === "connector_status") && MOODLE_AUTH_ERROR.test(message)) return "moodle";
  if ((tool.startsWith("union_") || tool === "connector_status") && UNION_AUTH_ERROR.test(message)) return "union";
  return null;
}

/** Remove local-laptop instructions that make no sense for the hosted runtime. */
export function hostedErrorText(message: string): string {
  const text = message
    .replace(/\s*Run `(?:npm run auth:[a-z-]+|(?:unicosm|study-connector) signin [a-z]+)`[^.]*(\.[^.]*retry)?\.?/gi, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  return /Moodle app token/i.test(text)
    ? `${text} The connector's owner renews it from their computer (sign in with the Moodle app sign-in, then update the hosted secret; see docs/CLOUD-RUN.md).`
    : text;
}

/**
 * The stdio connector child needs the container's settings (UCL_* paths,
 * DISPLAY/XAUTHORITY from xvfb-run, Playwright browser path). The MCP SDK's
 * default child environment drops them, so pass the runtime's environment
 * through, minus the runtime's own bearer secret.
 */
export function hostedChildEnvironment(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const child: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || name === "UCL_RUNTIME_TOKEN") continue;
    child[name] = value;
  }
  return child;
}

export function bearerMatches(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice("Bearer ".length));
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

export type HostedRuntimeOptions = {
  runtimeToken: string;
  relayOrigin: string;
  /** Additional-account runtimes only: binds sign-in links to this account. */
  accountId?: string | null;
  /** Relay path serving this account's sign-in page (opaque per-account handle). */
  signinPath?: string;
  store: StateStore;
  config: AppConfig;
  channel: string;
};

export class HostedRuntime {
  private session: ProductionMcpSession | undefined;
  private sessionStarting: Promise<ProductionMcpSession> | undefined;
  private state: HostedBrowserState = { cookies: [], origins: [] };
  private stateLoaded: Promise<void> | undefined;
  private readonly lastRefresh = new Map<SigninProvider, number>();
  private refreshing = new Map<SigninProvider, Promise<boolean>>();
  private signinActive = false;
  /** Nonces of sign-in links already used; links are single use. */
  private readonly usedSigninNonces = new Map<string, number>();
  private readonly key: Buffer;
  readonly sites: HostedSites;

  constructor(private readonly options: HostedRuntimeOptions) {
    this.key = signinKey(options.runtimeToken);
    this.sites = { moodle: options.config.moodle.siteUrl, union: options.config.union.siteUrl };
  }

  async ensureState(): Promise<void> {
    this.stateLoaded ??= (async () => {
      this.state = await this.options.store.load();
      await this.writeProviderFiles();
    })().catch((error: unknown) => {
      this.stateLoaded = undefined;
      throw error;
    });
    return this.stateLoaded;
  }

  stateSummary() {
    return { store: this.options.store.label, ...describeHostedState(this.state) };
  }

  async replaceState(update: HostedBrowserState): Promise<void> {
    await this.ensureState();
    this.state = mergeHostedState(this.state, update);
    await this.persistAndReload();
  }

  async callTool(tool: string, args: Record<string, unknown>): Promise<string> {
    await this.ensureState();
    try {
      return await (await this.ensureSession()).callTool(tool, args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cloudflare browser check|MOODLE_AJAX_NOT_JSON/i.test(message) && (tool.startsWith("moodle_") || tool === "connector_status")) {
        // A human-verification checkbox, not a sign-out: no silent refresh can
        // pass it. Hand the user the sign-in view so they can tick it.
        throw new Error(this.humanCheckInstruction());
      }
      const provider = authProviderForError(tool, message);
      if (!provider) throw error;

      if (await this.refresh(provider)) {
        try {
          return await (await this.ensureSession()).callTool(tool, args);
        } catch (retryError) {
          const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
          if (!authProviderForError(tool, retryMessage)) throw retryError;
        }
      }
      throw new Error(`${hostedErrorText(message)} ${this.signinInstruction(provider)}`.slice(0, MAX_ERROR_CHARS));
    }
  }

  humanCheckInstruction(): string {
    const link = this.mintLink("moodle");
    return `UCL Moodle's Cloudflare protection is asking the cloud connector for a human check ("Verify you are human"). You are still signed in. Open this private link on any device (valid 15 minutes), tick the box in the live view, wait for "Signed in", then retry: ${link}`;
  }

  signinInstruction(provider: SigninProvider): string {
    const label = provider === "moodle" ? "UCL Moodle" : "Students' Union UCL";
    const link = this.mintLink(provider);
    return `${label} needs you to sign in again. Open this private link on any device (valid 15 minutes) and complete the normal UCL sign-in; then retry: ${link}`;
  }

  mintLink(provider: SigninProvider): string {
    const token = mintSigninToken(this.key, provider, Date.now(), undefined, this.options.accountId ?? null);
    return signinLink(this.options.relayOrigin, token, this.options.signinPath ?? "/signin");
  }

  /** Verify a link token for this runtime and consume it (single use). */
  consumeSigninToken(token: string, now: number = Date.now()): ReturnType<typeof verifySigninToken> {
    const verified = verifySigninToken(this.key, token, now, this.options.accountId ?? null);
    if (!verified) return null;
    for (const [nonce, expiresAt] of this.usedSigninNonces) {
      if (expiresAt <= now) this.usedSigninNonces.delete(nonce);
    }
    if (this.usedSigninNonces.has(verified.nonce)) return null;
    this.usedSigninNonces.set(verified.nonce, verified.expiresAt);
    return verified;
  }

  /** Handle one browser sign-in WebSocket. The first frame must carry the link token. */
  handleSigninSocket(socket: WebSocket): void {
    const timer = setTimeout(() => socket.close(4401, "authentication timeout"), 10_000);
    socket.once("message", (data) => {
      clearTimeout(timer);
      void this.startSignin(socket, data.toString());
    });
  }

  private async startSignin(socket: WebSocket, firstFrame: string): Promise<void> {
    let token: unknown;
    try {
      token = (JSON.parse(firstFrame) as { type?: unknown; token?: unknown }).token;
    } catch {
      token = undefined;
    }
    const verified = typeof token === "string" ? this.consumeSigninToken(token) : null;
    if (!verified) {
      socket.send(JSON.stringify({ type: "error", message: "This sign-in link is invalid or has expired. Ask the assistant for a new one." }));
      socket.close(4403, "invalid token");
      return;
    }
    if (this.signinActive) {
      socket.send(JSON.stringify({ type: "error", message: "Another sign-in window is already open. Close it first." }));
      socket.close(4409, "busy");
      return;
    }
    this.signinActive = true;
    try {
      await this.ensureState();
      const session = new RemoteSigninSession(socket, {
        provider: verified.provider,
        state: this.state,
        sites: this.sites,
        channel: this.options.channel,
        onAuthenticated: async (fresh) => {
          this.adoptProviderState(verified.provider, fresh);
          await this.persistAndReload();
          console.error(`Hosted runtime: ${verified.provider} remote sign-in completed.`);
        },
      });
      socket.once("close", () => {
        this.signinActive = false;
      });
      await session.start();
    } catch {
      this.signinActive = false;
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ type: "error", message: "The cloud browser could not start. Try again shortly." }));
        socket.close(1011, "start failed");
      }
    }
  }

  async close(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    await session?.close();
  }

  private async refresh(provider: SigninProvider): Promise<boolean> {
    const pending = this.refreshing.get(provider);
    if (pending) return pending;
    const last = this.lastRefresh.get(provider) ?? 0;
    if (Date.now() - last < REFRESH_COOLDOWN_MS) return false;
    this.lastRefresh.set(provider, Date.now());

    const run = (async () => {
      try {
        // Release the provider browsers so the refresh does not compete for memory.
        await this.close();
        const fresh = await silentRefresh(provider, this.state, this.sites, this.options.channel);
        if (!fresh) {
          console.error(`Hosted runtime: silent ${provider} refresh needs user sign-in.`);
          return false;
        }
        this.adoptProviderState(provider, fresh);
        await this.persistAndReload();
        console.error(`Hosted runtime: silent ${provider} refresh succeeded.`);
        return true;
      } catch {
        console.error(`Hosted runtime: silent ${provider} refresh failed.`);
        return false;
      } finally {
        this.refreshing.delete(provider);
      }
    })();
    this.refreshing.set(provider, run);
    return run;
  }

  /**
   * Take the provider's cookies from a fresh browser state, plus any renewed
   * shared identity-provider cookies, without discarding the other provider.
   */
  private adoptProviderState(provider: SigninProvider, fresh: HostedBrowserState): void {
    this.state = replaceHostCookies(this.state, fresh, providerCookieHosts(provider, this.sites));
  }

  private async persistAndReload(): Promise<void> {
    await this.options.store.save(this.state);
    await this.writeProviderFiles();
    await this.close();
  }

  private async writeProviderFiles(): Promise<void> {
    const text = JSON.stringify(this.state);
    const targets = [
      browserStorageStatePath(this.options.config.moodle.browserProfile),
      unionStorageStatePath(this.options.config.union.profileDirectory),
    ];
    for (const target of targets) {
      if (this.state.cookies.length === 0) {
        await fs.rm(target, { force: true });
        continue;
      }
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, text, { encoding: "utf8", mode: 0o600 });
    }
  }

  private async ensureSession(): Promise<ProductionMcpSession> {
    if (this.session) return this.session;
    this.sessionStarting ??= (async () => {
      const session = new ProductionMcpSession({ env: hostedChildEnvironment() });
      await session.connect();
      this.session = session;
      return session;
    })().finally(() => {
      this.sessionStarting = undefined;
    });
    return this.sessionStarting;
  }
}

async function readBody(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) throw new Error("Request body too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function sanitize(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.replace(/[\r\n\t]+/g, " ").trim() || "Hosted tool call failed.").slice(0, MAX_ERROR_CHARS);
}

export function createRuntimeServer(runtime: HostedRuntime, runtimeToken: string): http.Server {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://runtime.local");
      // Cloud Run reserves paths ending in "z" (e.g. /healthz), so /health is canonical.
      if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/healthz")) {
        json(response, 200, { ok: true, service: "ucl-study-connector-runtime" });
        return;
      }
      if (!bearerMatches(request.headers.authorization, runtimeToken)) {
        json(response, 401, { ok: false, error: "Unauthorized." });
        return;
      }

      try {
        if (request.method === "POST" && url.pathname === "/call") {
          const body = JSON.parse(await readBody(request)) as { tool?: unknown; arguments?: unknown };
          if (typeof body.tool !== "string") throw new Error("Missing tool name.");
          const args = typeof body.arguments === "object" && body.arguments !== null && !Array.isArray(body.arguments)
            ? body.arguments as Record<string, unknown>
            : {};
          try {
            json(response, 200, { ok: true, content: await runtime.callTool(body.tool, args) });
          } catch (error) {
            json(response, 200, { ok: false, error: sanitize(error) });
          }
          return;
        }
        if (request.method === "PUT" && url.pathname === "/state") {
          await runtime.replaceState(parseHostedState(await readBody(request)));
          json(response, 200, { ok: true, ...runtime.stateSummary() });
          return;
        }
        if (request.method === "GET" && url.pathname === "/state/summary") {
          await runtime.ensureState();
          json(response, 200, { ok: true, ...runtime.stateSummary() });
          return;
        }
        if (request.method === "POST" && url.pathname === "/signin-link") {
          const body = JSON.parse(await readBody(request)) as { provider?: unknown };
          if (body.provider !== "moodle" && body.provider !== "union") throw new Error("provider must be moodle or union.");
          json(response, 200, { ok: true, link: runtime.mintLink(body.provider) });
          return;
        }
        json(response, 404, { ok: false, error: "Not found." });
      } catch (error) {
        json(response, 400, { ok: false, error: sanitize(error) });
      }
    })();
  });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://runtime.local");
    if (url.pathname !== "/signin" || !bearerMatches(request.headers.authorization, runtimeToken)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => runtime.handleSigninSocket(ws));
  });

  return server;
}

export async function main(): Promise<void> {
  const runtimeToken = process.env.UCL_RUNTIME_TOKEN?.trim();
  if (!runtimeToken || runtimeToken.length < 32) throw new Error("UCL_RUNTIME_TOKEN must be set (32+ characters).");
  const egressUrl = process.env.UCL_EGRESS_URL?.trim();
  let egress: EgressSocksServer | undefined;
  if (egressUrl) {
    egress = new EgressSocksServer({ tunnelUrl: egressUrl, runtimeToken });
    await egress.start();
    process.env.UCL_BROWSER_SOCKS = "socks5://127.0.0.1:1080";
    console.error("UCL Study hosted runtime home-egress SOCKS listener is ready on 127.0.0.1:1080.");
  }
  const config = loadConfig();
  const accountId = process.env.UCL_ACCOUNT_ID?.trim() || null;
  if (accountId && !/^[a-z][a-z0-9-]{2,15}$/.test(accountId)) throw new Error("UCL_ACCOUNT_ID is invalid.");
  const signinPath = process.env.UCL_SIGNIN_PATH?.trim() || "/signin";
  if (!SIGNIN_PATH_PATTERN.test(signinPath)) throw new Error("UCL_SIGNIN_PATH is invalid.");
  if (Boolean(accountId) !== (signinPath !== "/signin")) {
    throw new Error("UCL_ACCOUNT_ID and an account-specific UCL_SIGNIN_PATH must be set together.");
  }
  const relayOrigin = process.env.UCL_PUBLIC_RELAY_ORIGIN?.trim();
  if (!relayOrigin || !/^https:\/\/[^/]+$/.test(relayOrigin)) {
    throw new Error("UCL_PUBLIC_RELAY_ORIGIN must be set to the relay's https origin (deploy.ps1 sets it).");
  }
  const runtime = new HostedRuntime({
    runtimeToken,
    accountId,
    signinPath,
    relayOrigin,
    store: stateStoreFromEnv(),
    config,
    channel: config.moodle.browserChannel,
  });
  const port = Number(process.env.PORT ?? "8080");
  const server = createRuntimeServer(runtime, runtimeToken);
  server.listen(port, () => console.error(`UCL Study hosted runtime listening on :${port}.`));

  const shutdown = (signal: string) => {
    console.error(`UCL Study hosted runtime received ${signal}; stopping.`);
    server.close();
    void Promise.all([runtime.close(), egress?.close()]).finally(() => process.exit(0));
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main().catch((error: unknown) => {
    console.error(`UCL Study hosted runtime failed: ${sanitize(error)}`);
    process.exitCode = 1;
  });
}
