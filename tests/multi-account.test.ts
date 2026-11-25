import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import {
  accountForInvitation,
  approvedRuntimeOrigin,
  enabledAccountBySigninHandle,
  enabledAccountByToken,
  parseAccountRegistry,
  registryAccounts,
} from "../relay-worker/src/account-registry.js";
import { verifySigninCapability } from "../relay-worker/src/cloud-runtime.js";
import {
  closeOwnedClientStreams,
  newClientAttachment,
  readClientAttachment,
  routeAgentFrame,
  routeClientFrame,
  WireIdAllocator,
} from "../relay-worker/src/egress-client-streams.js";
import { routeForAccount } from "../relay-worker/src/relay-accounts.js";
import { decodeEgressFrame, EGRESS_FRAME_TYPE, encodeEgressFrame } from "../src/hosted/egress-protocol.js";
import { mintSigninToken, signinKey, signinLink, verifySigninToken } from "../src/hosted/signin-token.js";
import { inviteAccount, registerAccount } from "../tools/relay-accounts.js";

const OWNER = "local_account";
const OWNER_TOKEN = "o".repeat(48);
const TOKEN_B = "b".repeat(48);
const TOKEN_C = "c".repeat(48);
const HANDLE_B = "H".repeat(32);
const HANDLE_C = "J".repeat(32);

function registry(overrides: Record<string, unknown>[] = []) {
  return JSON.stringify({
    version: 1,
    accounts: [
      { id: "second-student", enabled: true, runtimeUrl: "https://ucl-rt-second-student-abc-ew.a.run.app", runtimeToken: TOKEN_B, signinHandle: HANDLE_B },
      { id: "student-c", enabled: false, runtimeUrl: "https://ucl-rt-student-c-abc-ew.a.run.app", runtimeToken: TOKEN_C, signinHandle: HANDLE_C },
      ...overrides,
    ],
  });
}

function env(raw: string | undefined = registry()) {
  return {
    ACCOUNT_REGISTRY: raw,
    DEV_ACCOUNT_ID: OWNER,
    RUNTIME_URL: "https://ucl-study-runtime-abc-ew.a.run.app",
    RUNTIME_TOKEN: OWNER_TOKEN,
  };
}

test("registry accepts isolated accounts and rejects reuse of owner identity or credentials", () => {
  assert.equal(parseAccountRegistry(registry(), { ownerId: OWNER, ownerRuntimeToken: OWNER_TOKEN }).length, 2);
  const bad = (entry: Record<string, unknown>) => JSON.stringify({ version: 1, accounts: [{
    id: "student-x", enabled: true, runtimeUrl: "https://x-abc.a.run.app", runtimeToken: "x".repeat(40), signinHandle: "K".repeat(30), ...entry,
  }] });
  for (const entry of [
    { id: OWNER },
    { id: "admin" },
    { id: "Has-Upper" },
    { runtimeToken: OWNER_TOKEN },
    { runtimeToken: "short" },
    { runtimeUrl: "http://x-abc.a.run.app" },
    { runtimeUrl: "https://evil.example.com" },
    { runtimeUrl: "https://x-abc.a.run.app/path" },
    { signinHandle: "short" },
    { invitation: { sha256: "nothex", expiresAt: 1 } },
  ]) {
    assert.throws(() => parseAccountRegistry(bad(entry), { ownerId: OWNER, ownerRuntimeToken: OWNER_TOKEN }), JSON.stringify(entry));
  }
  assert.throws(() => parseAccountRegistry(registry([{ id: "student-d", enabled: true, runtimeUrl: "https://d-abc.a.run.app", runtimeToken: TOKEN_B, signinHandle: "L".repeat(30) }]), { ownerId: OWNER }));
  assert.equal(approvedRuntimeOrigin("https://user:pw@x-abc.a.run.app"), false);
});

test("an invalid registry fails closed for every additional account but leaves the owner routed", () => {
  const broken = env("{not json");
  assert.deepEqual(registryAccounts(broken), []);
  assert.equal(routeForAccount(broken, "second-student").kind, "denied");
  const owner = routeForAccount(broken, OWNER);
  assert.equal(owner.kind, "runtime");
  assert.equal(owner.kind === "runtime" && owner.runtime.RUNTIME_TOKEN, OWNER_TOKEN);
});

test("grants route only to their own runtime; unknown and disabled accounts never fall back to the owner", () => {
  const e = env();
  const b = routeForAccount(e, "second-student");
  assert.equal(b.kind === "runtime" && b.runtime.RUNTIME_TOKEN, TOKEN_B);
  assert.equal(b.kind === "runtime" && b.runtime.RUNTIME_URL, "https://ucl-rt-second-student-abc-ew.a.run.app");
  assert.equal(routeForAccount(e, "student-c").kind, "denied");
  assert.equal(routeForAccount(e, "nobody").kind, "denied");
  assert.equal(routeForAccount(e, null).kind, "denied");
  assert.equal(routeForAccount(e, "reviewer_demo").kind, "reviewer");
  const owner = routeForAccount(e, OWNER);
  assert.equal(owner.kind === "runtime" && owner.runtime.RUNTIME_TOKEN, OWNER_TOKEN);
});

test("egress and sign-in lookups resolve only enabled accounts", () => {
  const e = env();
  assert.equal(enabledAccountByToken(e, TOKEN_B)?.id, "second-student");
  assert.equal(enabledAccountByToken(e, TOKEN_C), null);
  assert.equal(enabledAccountByToken(e, OWNER_TOKEN), null);
  assert.equal(enabledAccountBySigninHandle(e, HANDLE_B)?.id, "second-student");
  assert.equal(enabledAccountBySigninHandle(e, HANDLE_C), null);
  assert.equal(enabledAccountBySigninHandle(e, "../../etc"), null);
});

test("invitation codes are bound to one account, expire and need the account enabled", async () => {
  const code = "ucl-" + "z".repeat(32);
  const sha256 = crypto.createHash("sha256").update(code).digest("hex");
  const raw = JSON.stringify({ version: 1, accounts: [
    { id: "second-student", enabled: true, runtimeUrl: "https://b-abc.a.run.app", runtimeToken: TOKEN_B, signinHandle: HANDLE_B, invitation: { sha256, expiresAt: 10_000 } },
    { id: "student-c", enabled: false, runtimeUrl: "https://c-abc.a.run.app", runtimeToken: TOKEN_C, signinHandle: HANDLE_C, invitation: { sha256: "0".repeat(64), expiresAt: 10_000 } },
  ] });
  const e = env(raw);
  assert.equal((await accountForInvitation(e, code, 5_000))?.account.id, "second-student");
  assert.equal(await accountForInvitation(e, code, 10_001), null);
  assert.equal(await accountForInvitation(e, "ucl-" + "y".repeat(32), 5_000), null);
  assert.equal(await accountForInvitation(e, OWNER_TOKEN, 5_000), null);
});

test("sign-in capabilities are bound to one account's runtime and route", async () => {
  const keyB = signinKey(TOKEN_B);
  const tokenB = mintSigninToken(keyB, "moodle", Date.now(), 60_000, "second-student");
  // Runtime side.
  assert.ok(verifySigninToken(keyB, tokenB, Date.now(), "second-student"));
  assert.equal(verifySigninToken(keyB, tokenB, Date.now(), null), null);
  assert.equal(verifySigninToken(keyB, tokenB, Date.now(), "student-c"), null);
  assert.equal(verifySigninToken(signinKey(OWNER_TOKEN), tokenB, Date.now(), "second-student"), null);
  // Relay side (WebCrypto) agrees with the runtime's Node implementation.
  assert.equal(await verifySigninCapability(TOKEN_B, tokenB, "second-student"), true);
  assert.equal(await verifySigninCapability(TOKEN_B, tokenB, null), false);
  assert.equal(await verifySigninCapability(OWNER_TOKEN, tokenB, "second-student"), false);
  assert.equal(await verifySigninCapability(TOKEN_B, `${tokenB}x`, "second-student"), false);
  // Owner links carry no binding and still verify on the owner route only.
  const ownerToken = mintSigninToken(signinKey(OWNER_TOKEN), "moodle");
  assert.equal(await verifySigninCapability(OWNER_TOKEN, ownerToken, null), true);
  assert.equal(await verifySigninCapability(OWNER_TOKEN, ownerToken, "second-student"), false);
  const expired = mintSigninToken(keyB, "moodle", 1_000, 1_000, "second-student");
  assert.equal(await verifySigninCapability(TOKEN_B, expired, "second-student"), false);

  const link = new URL(signinLink("https://relay.example", tokenB, `/signin/a/${HANDLE_B}`));
  assert.equal(link.pathname, `/signin/a/${HANDLE_B}`);
  assert.equal(link.search, "");
  assert.throws(() => signinLink("https://relay.example", tokenB, "/evil"));
});

class FakeSocket {
  readonly sent: Uint8Array[] = [];
  constructor(private attachment: unknown) {}
  deserializeAttachment(): unknown { return structuredClone(this.attachment); }
  serializeAttachment(value: unknown): void { this.attachment = structuredClone(value); }
  send(message: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof message === "string") throw new Error("binary only");
    const bytes = message instanceof ArrayBuffer ? new Uint8Array(message) : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
    this.sent.push(bytes.slice());
  }
}

const frame = (type: number, id: number, payload?: string) =>
  decodeEgressFrame(encodeEgressFrame(type as 1, id, payload));

test("colliding client-local stream IDs from two runtimes are demultiplexed, never broadcast", () => {
  const allocator = new WireIdAllocator();
  const a = new FakeSocket(newClientAttachment(OWNER));
  const b = new FakeSocket(newClientAttachment("second-student"));
  const clients = [a, b];

  const openA = routeClientFrame(a, frame(EGRESS_FRAME_TYPE.OPEN, 7, "moodle.ucl.ac.uk:443"), clients, allocator);
  const openB = routeClientFrame(b, frame(EGRESS_FRAME_TYPE.OPEN, 7, "moodle.ucl.ac.uk:443"), clients, allocator);
  assert.equal(openA.action, "forward");
  assert.equal(openB.action, "forward");
  const wireA = decodeEgressFrame((openA as { frame: Uint8Array }).frame).streamId;
  const wireB = decodeEgressFrame((openB as { frame: Uint8Array }).frame).streamId;
  assert.notEqual(wireA, wireB);
  assert.equal(new TextDecoder().decode(decodeEgressFrame((openB as { frame: Uint8Array }).frame).payload), "moodle.ucl.ac.uk:443");

  // Agent data for B's wire stream reaches only B, rewritten to B's local ID.
  const toB = routeAgentFrame(frame(EGRESS_FRAME_TYPE.DATA, wireB, "secret-b"), clients);
  assert.equal(toB.action, "deliver");
  assert.equal(toB.action === "deliver" && toB.socket, b);
  assert.deepEqual(toB.action === "deliver" && decodeEgressFrame(toB.frame), { type: EGRESS_FRAME_TYPE.DATA, streamId: 7, payload: new TextEncoder().encode("secret-b") });

  // A cannot address B's wire ID: wire IDs are never valid local IDs for another socket.
  const spoof = routeClientFrame(a, frame(EGRESS_FRAME_TYPE.DATA, wireB, "spoof"), clients, allocator);
  assert.ok(spoof.action === "drop" || (spoof.action === "forward" && decodeEgressFrame(spoof.frame).streamId === wireA));

  // Duplicate OPEN and client-sent OPEN_OK are protocol violations.
  assert.equal(routeClientFrame(a, frame(EGRESS_FRAME_TYPE.OPEN, 7, "x:443"), clients, allocator).action, "close");
  assert.equal(routeClientFrame(a, frame(EGRESS_FRAME_TYPE.OPEN_OK, 7), clients, allocator).action, "close");

  // A disconnecting closes only A's wire stream.
  const agent = new FakeSocket({ role: "agent" });
  assert.deepEqual(closeOwnedClientStreams(a, [agent]), [wireA]);
  assert.deepEqual(readClientAttachment(b)?.streams, [[7, wireB]]);
  // Agent data for A's dead wire stream is not delivered to anyone.
  assert.equal(routeAgentFrame(frame(EGRESS_FRAME_TYPE.DATA, wireA, "late"), clients).action, "drop");
});

test("wire mapping survives hibernation: a fresh allocator skips IDs still held in attachments", () => {
  const a = new FakeSocket(newClientAttachment(OWNER));
  const b = new FakeSocket(newClientAttachment("second-student"));
  const first = routeClientFrame(a, frame(EGRESS_FRAME_TYPE.OPEN, 1, "h:443"), [a, b], new WireIdAllocator());
  const held = decodeEgressFrame((first as { frame: Uint8Array }).frame).streamId;
  // Durable Object woke from hibernation: in-memory allocator state is gone.
  const after = routeClientFrame(b, frame(EGRESS_FRAME_TYPE.OPEN, 1, "h:443"), [a, b], new WireIdAllocator());
  assert.notEqual(decodeEgressFrame((after as { frame: Uint8Array }).frame).streamId, held);
  const back = routeAgentFrame(frame(EGRESS_FRAME_TYPE.OPEN_OK, held), [a, b]);
  assert.equal(back.action === "deliver" && back.socket, a);
});

test("per-client stream cap answers OPEN_FAIL without touching the agent", () => {
  const allocator = new WireIdAllocator();
  const a = new FakeSocket(newClientAttachment(OWNER));
  for (let id = 1; id <= 3; id += 1) assert.equal(routeClientFrame(a, frame(EGRESS_FRAME_TYPE.OPEN, id, "h:443"), [a], allocator, 3).action, "forward");
  const capped = routeClientFrame(a, frame(EGRESS_FRAME_TYPE.OPEN, 4, "h:443"), [a], allocator, 3);
  assert.equal(capped.action, "reply");
  assert.equal(capped.action === "reply" && decodeEgressFrame(capped.frame).type, EGRESS_FRAME_TYPE.OPEN_FAIL);
});

test("admin tool registers accounts disabled and mints hashed one-time invitations", () => {
  let reg = registerAccount({ version: 1, accounts: [] }, "second-student", "https://ucl-rt-second-student-abc-ew.a.run.app/", TOKEN_B);
  assert.equal(reg.accounts[0]?.enabled, false);
  assert.match(reg.accounts[0]!.signinHandle, /^[A-Za-z0-9_-]{32}$/);
  const handle = reg.accounts[0]!.signinHandle;
  reg = registerAccount(reg, "second-student", "https://ucl-rt-second-student-abc-ew.a.run.app", TOKEN_B);
  assert.equal(reg.accounts[0]!.signinHandle, handle, "re-register keeps the sign-in handle");
  const { registry: invited, code } = inviteAccount(reg, "second-student", 7, 0);
  assert.equal(invited.accounts[0]!.invitation!.sha256, crypto.createHash("sha256").update(code).digest("hex"));
  assert.ok(!JSON.stringify(invited).includes(code), "the code itself is never stored");
  assert.throws(() => registerAccount(reg, "second-student", "https://evil.example", TOKEN_B));
  assert.throws(() => inviteAccount(reg, "nobody", 7));
});

test("runtime sign-in links are single use and bound to the runtime's account", async () => {
  const { HostedRuntime } = await import("../src/hosted/runtime-server.js");
  const make = (accountId: string | null) => new HostedRuntime({
    runtimeToken: TOKEN_B,
    relayOrigin: "https://relay.example",
    accountId,
    signinPath: accountId ? `/signin/a/${HANDLE_B}` : "/signin",
    store: { label: "memory", load: async () => ({ cookies: [], origins: [] }), save: async () => {} } as never,
    config: { moodle: { siteUrl: "https://moodle.ucl.ac.uk" }, union: { siteUrl: "https://studentsunionucl.org" } } as never,
    channel: "chromium",
  });
  const runtime = make("second-student");
  const link = new URL(runtime.mintLink("moodle"));
  assert.equal(link.pathname, `/signin/a/${HANDLE_B}`);
  const token = new URLSearchParams(link.hash.slice(1)).get("t")!;
  assert.ok(runtime.consumeSigninToken(token));
  assert.equal(runtime.consumeSigninToken(token), null, "second use is refused");
  // Same token key, different account binding: refused.
  assert.equal(make(null).consumeSigninToken(new URLSearchParams(new URL(make("second-student").mintLink("moodle")).hash.slice(1)).get("t")!), null);
});
