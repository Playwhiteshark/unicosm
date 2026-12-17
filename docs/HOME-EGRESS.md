# Home egress tunnel

Some university sites (UCL Moodle among them) challenge requests that come from cloud datacenter IP addresses. The hosted connector can keep Chromium on the cloud host while sending only approved university, Students' Union, Panopto and Microsoft sign-in HTTPS connections through a small **egress agent** on an always-on Linux device (for example a Raspberry Pi) on a home or campus network. This avoids the datacenter-IP treatment without moving browser state or document processing onto the device.

```text
Playwright -> local SOCKS5 (cloud runtime) -> WebSocket -> relay Durable Object
                                                       -> outbound egress agent -> target:443
```

The agent opens the WebSocket outbound, so it requires no inbound port or NAT rule. The relay and agent only forward TCP bytes. Browser-to-provider TLS remains end-to-end, and the tunnel cannot see cookies, credentials, page content or TLS plaintext.

Only port 443 on the allowlist in `src/hosted/egress-protocol.ts` may transit the agent. All other destinations, a missing tunnel, a rejected/failed open, or a 15-second tunnel timeout use the runtime's normal direct network path. The Python agent carries the same allowlist and caps itself at 64 concurrent streams.

## Relay Worker

Create a separate random agent bearer secret in the existing relay Worker:

```sh
cd relay-worker
npx wrangler secret put EGRESS_AGENT_TOKEN
```

`RUNTIME_TOKEN` remains the runtime bearer secret. The Worker exposes:

- `wss://<relay>/egress/agent` for the agent, authenticated with `EGRESS_AGENT_TOKEN`;
- `wss://<relay>/egress/client` for the cloud runtime, authenticated with `RUNTIME_TOKEN`.

Both roles rendezvous in the single SQLite-backed `EgressTunnel` Durable Object. A replacement connection closes the previous connection of the same role.

## Cloud runtime

Set:

```text
UCL_EGRESS_URL=wss://<relay>/egress/client
```

The hosted runtime uses its existing `UCL_RUNTIME_TOKEN` for the tunnel handshake. When `UCL_EGRESS_URL` is present it starts SOCKS5 on `127.0.0.1:1080`, sets `UCL_BROWSER_SOCKS`, and then starts browser/stdio work so every Playwright browser context inherits the proxy.

## Egress agent

The agent is `deploy/home-egress/egress_agent.py`. It runs on any always-on Linux device with Python 3.11 or newer (a Raspberry Pi is enough) and needs a network from which the university's sites are reachable. Create `/etc/ucl-egress/agent.env` before installation:

```text
UCL_EGRESS_AGENT_URL=wss://<relay>/egress/agent
UCL_EGRESS_AGENT_TOKEN=<same random Worker agent secret>
```

Protect it, then install from this repository checkout:

```sh
sudo chown root:root /etc/ucl-egress/agent.env
sudo chmod 600 /etc/ucl-egress/agent.env
sudo sh deploy/home-egress/install.sh
```

Keep the deployment scripts and related Linux runtime files LF-terminated because the device runs them directly.

The installer creates `/opt/ucl-egress/venv`, installs the pinned `websockets` dependency, and enables `ucl-egress-agent.service` as the user who ran `sudo` (or `UCL_EGRESS_USER`; never root). The service reconnects with exponential backoff capped at 60 seconds and logs only connection state, destination hostnames and per-stream byte counts.

The agent only allows the university's domains (UCL by default; set `UNICOSM_EGRESS_HOSTS` to a comma-separated list to change them).

To stop or inspect it:

```sh
sudo systemctl stop ucl-egress-agent
sudo systemctl status ucl-egress-agent
journalctl -u ucl-egress-agent
```

## Optional outbound SSH admin channel

The same relay and framed TCP protocol can carry an optional, separate outbound-only admin channel for remote SSH to the agent device, which is useful when it sits on a network with client isolation or no inbound access. Both the device and the administrator's machine initiate a WebSocket connection to the public relay.

```text
OpenSSH -> ProxyCommand -> wss://<relay>/admin/client
                              -> EgressTunnel instance "admin"
                              -> wss://<relay>/admin/agent -> 127.0.0.1:22 on the device
```

The admin routes reuse the `EgressTunnel` Durable Object class but rendezvous in a separate `idFromName("admin")` instance. Configure two independent optional Worker secrets:

```sh
cd relay-worker
npx wrangler secret put ADMIN_AGENT_TOKEN
npx wrangler secret put ADMIN_CLIENT_TOKEN
```

Both routes return `503` until their secret is configured. `ADMIN_AGENT_TOKEN` authenticates only the device side; `ADMIN_CLIENT_TOKEN` authenticates only the administrator side.

On the device, create `/etc/ucl-egress/admin.env` (root-owned, mode `600`) and rerun the installer, which then also enables `ucl-admin-agent.service`:

```text
UCL_EGRESS_AGENT_URL=wss://<relay>/admin/agent
UCL_EGRESS_AGENT_TOKEN=<same random ADMIN_AGENT_TOKEN Worker secret>
```

The admin service sets `UCL_EGRESS_MODE=admin`; in this mode the agent accepts only the exact `127.0.0.1:22` and `127.0.0.1:8765` OPEN targets and returns `OPEN_FAIL` for every other destination.

On the administrator's machine, put the client route and token in the environment or `.env`:

```text
UCL_ADMIN_URL=wss://<relay>/admin/client
UCL_ADMIN_TOKEN=<same random ADMIN_CLIENT_TOKEN Worker secret>
```

`tools/server-ssh-proxy.mjs` is a Node.js OpenSSH `ProxyCommand` (on Windows use the `tools/server-ssh-proxy.cmd` wrapper, which finds the adjacent `.mjs` without relying on the working directory or on paths without spaces). It writes diagnostics only to stderr, leaving stdout for SSH tunnel bytes. Example SSH config:

```sshconfig
Host <agent-host>
  User <agent-user>
  ProxyCommand node "<repo>/tools/server-ssh-proxy.mjs"
```

SSH key authentication stays end-to-end between OpenSSH and the device; the relay only sees encrypted SSH bytes.

## What to expect

- With the runtime routed through the agent, Moodle pages and its data endpoint are reached from a residential or campus address and are typically not challenged. Without the agent, a datacenter-hosted browser can face Cloudflare's interactive "Verify you are human" check.
- Panopto's CDN and Moodle's S3 file storage go direct and are not routed through the agent. They are not challenged, and piping large downloads through a small device can make transcripts time out.
- The device must stay powered and connected.

## Runtime reconnects

The egress client is the owner's runtime, authenticated with its `RUNTIME_TOKEN`. A reconnecting runtime replaces its previous socket. The relay gives every stream its own wire ID and rewrites stream IDs in both directions, so streams of the replaced socket being closed never collide with the new socket's; the wire format and allowlist are unchanged.
