# Home egress tunnel

The hosted connector can keep Chromium in Google Cloud Run while sending only approved UCL, Students' Union, Panopto and Microsoft sign-in HTTPS connections through a Raspberry Pi on the user's home network. This avoids the Cloudflare treatment of Google datacenter source IPs without moving browser state or document processing onto the Pi.

```text
Playwright -> local SOCKS5 (Cloud Run) -> WebSocket -> relay Durable Object
                                                    -> outbound Pi agent -> target:443
```

The Pi opens the WebSocket outbound, so it requires no inbound port or NAT rule. The relay and Pi only forward TCP bytes. Browser-to-provider TLS remains end-to-end, and the tunnel cannot see cookies, credentials, page content or TLS plaintext.

Only port 443 on the allowlist in `src/hosted/egress-protocol.ts` may transit the Pi. All other destinations, a missing tunnel, a rejected/failed open, or a 15-second tunnel timeout use the runtime's normal direct network path. The Python agent carries the same allowlist and caps itself at 64 concurrent streams.

## Relay Worker

Create a separate random agent bearer secret in the existing relay Worker:

```sh
cd relay-worker
npx wrangler secret put EGRESS_AGENT_TOKEN
```

`RUNTIME_TOKEN` remains the Cloud Run runtime bearer secret. The Worker exposes:

- `wss://<relay>/egress/agent` for the Pi, authenticated with `EGRESS_AGENT_TOKEN`;
- `wss://<relay>/egress/client` for Cloud Run, authenticated with `RUNTIME_TOKEN`.

Both roles rendezvous in the single SQLite-backed `EgressTunnel` Durable Object. A replacement connection closes the previous connection of the same role.

## Cloud Run runtime

Set:

```text
UCL_EGRESS_URL=wss://<relay>/egress/client
```

The hosted runtime uses its existing `UCL_RUNTIME_TOKEN` for the tunnel handshake. When `UCL_EGRESS_URL` is present it starts SOCKS5 on `127.0.0.1:1080`, sets `UCL_BROWSER_SOCKS`, and then starts browser/stdio work so every Playwright browser context inherits the proxy.

## Raspberry Pi agent

The agent needs Python 3.11 or newer. Create `/etc/ucl-egress/agent.env` before installation:

```text
UCL_EGRESS_AGENT_URL=wss://<relay>/egress/agent
UCL_EGRESS_AGENT_TOKEN=<same random Worker agent secret>
```

Protect it, then install from this repository checkout:

```sh
sudo chown root:root /etc/ucl-egress/agent.env
sudo chmod 600 /etc/ucl-egress/agent.env
sudo sh deploy/pi-egress/install.sh
```

Keep the deployment scripts and related Linux runtime files LF-terminated because the Pi runs them directly.

The installer creates `/opt/ucl-egress/venv`, installs the pinned `websockets` dependency, and enables `ucl-egress-agent.service` as user `egress-user`. The service reconnects with exponential backoff capped at 60 seconds and logs only connection state, destination hostnames and per-stream byte counts.

To stop or inspect it:

```sh
sudo systemctl stop ucl-egress-agent
sudo systemctl status ucl-egress-agent
journalctl -u ucl-egress-agent
```

## Outbound SSH admin channel

The same relay and framed TCP protocol provide a separate outbound-only admin
channel for remote SSH when the Pi is on UCL eduroam. Eduroam client isolation
and the Pi's private `10.x` address do not need an exception: the Pi agent and
the laptop client each initiate a WebSocket connection to the public relay.

```text
OpenSSH -> ProxyCommand -> wss://<relay>/admin/client
                              -> EgressTunnel instance "admin"
                              -> wss://<relay>/admin/agent -> 127.0.0.1:22 on Pi
```

The admin routes reuse the existing `EgressTunnel` Durable Object class but
rendezvous in the separate `idFromName("admin")` instance. Configure two
independent optional Worker secrets:

```sh
cd relay-worker
npx wrangler secret put ADMIN_AGENT_TOKEN
npx wrangler secret put ADMIN_CLIENT_TOKEN
```

Both `/admin/agent` and `/admin/client` return `503` until their corresponding
secret is configured. `ADMIN_AGENT_TOKEN` authenticates only the Pi side;
`ADMIN_CLIENT_TOKEN` authenticates only the laptop side.

On the Pi, create `/etc/ucl-egress/admin.env` with the agent route and the
`ADMIN_AGENT_TOKEN` value:

```text
UCL_EGRESS_AGENT_URL=wss://<relay>/admin/agent
UCL_EGRESS_AGENT_TOKEN=<same random ADMIN_AGENT_TOKEN Worker secret>
```

Protect it before rerunning the installer:

```sh
sudo chown root:root /etc/ucl-egress/admin.env
sudo chmod 600 /etc/ucl-egress/admin.env
sudo sh deploy/pi-egress/install.sh
```

When that root-owned mode-`600` file exists, the installer also installs and
starts `ucl-admin-agent.service`. If it is absent, admin-agent installation is
skipped and the ordinary home-egress service is unchanged. The admin service
sets `UCL_EGRESS_MODE=admin`; in this mode the agent accepts only the exact
`127.0.0.1:22` and `127.0.0.1:8765` OPEN targets and returns `OPEN_FAIL` for
every other destination.

On the laptop, put the client route and `ADMIN_CLIENT_TOKEN` value in the
repository-root gitignored `.env`, or set them in the `ProxyCommand` process
environment:

```text
UCL_ADMIN_URL=wss://<relay>/admin/client
UCL_ADMIN_TOKEN=<same random ADMIN_CLIENT_TOKEN Worker secret>
```

`tools/pi-ssh-proxy.mjs` is a Node.js 20+ OpenSSH `ProxyCommand`. It uses the
existing `ws` dependency and a minimal in-file implementation of the canonical
five-byte frame codec; deterministic tests compare that copy byte-for-byte with
`src/hosted/egress-protocol.ts`. The helper writes diagnostics only to stderr,
leaving stdout exclusively for SSH tunnel bytes.

Add this entry to the laptop's SSH config, replacing `<repo>` with the local
repository path:

```sshconfig
Host my-server-remote
  User egress-user
  ProxyCommand node "<repo>/tools/pi-ssh-proxy.mjs"
```

Then connect normally with `ssh my-server-remote`. SSH key authentication stays
end-to-end between OpenSSH and the Pi; the relay only sees encrypted SSH bytes.

### Windows OpenSSH ProxyCommand paths with spaces

**Observed 22 November 2026:** On the laptop, the relay helper exists in a local project worktree and `ssh -G my-server-remote` prints the correct quoted absolute path. However, starting SSH from `C:\Windows\System32` caused Node to look for `C:\Windows\System32\STUFF\UCL-Study-Connector-edge\tools\pi-ssh-proxy.mjs`. The path crosses a directory containing a space (`CODING STUFF`), consistent with Windows OpenSSH `ProxyCommand` argument-quoting limitations. This failure happens **before contacting the Pi or Cloudflare**. The existence of the file and `ssh -G` output do not demonstrate a working runtime command.

**Proposed reversible workaround, not yet tested on this specific laptop:** leave the real JavaScript helper and its gitignored `.env` untouched, and create a Windows command wrapper in the space-free `%USERPROFILE%\.ssh` directory. On the laptop PowerShell:

```powershell
$wrapper = Join-Path $HOME '.ssh\my-server-proxy.cmd'
@'
@echo off
node "%USERPROFILE%\CODING STUFF\UCL-Study-Connector-edge\tools\pi-ssh-proxy.mjs"
'@ | Set-Content -LiteralPath $wrapper -Encoding ASCII

# One-off test: overrides saved ProxyCommand; no SSH config edit yet.
$proxy = "ProxyCommand=cmd.exe /d /c $($wrapper.Replace('\','/'))"
ssh -o $proxy my-server-remote "ip -4 -o addr show dev wlan0"
```

The wrapper uses the established `-edge` checkout and contains no credentials. If this one-off test succeeds, change **only** the `ProxyCommand` line under `Host my-server-remote` in `%USERPROFILE%\.ssh\config` to `ProxyCommand cmd.exe /d /c C:/Users/<actual-user>/.ssh/my-server-proxy.cmd`. Keep all other SSH options, keys and the repository `.env` unchanged. If it fails, investigate the **new** error before editing SSH config; for example, `Cannot find package 'ws'` suggests project dependencies are absent, and `UCL_ADMIN_URL`/`UCL_ADMIN_TOKEN` errors suggest missing local configuration. Do not print secrets. To undo, restore the old ProxyCommand and delete only the new wrapper.

The resulting command `ssh my-server-remote "ip -4 -o addr show dev wlan0"` returns the Pi's eduroam IP **via the Cloudflare SSH relay**; a subsequent ping from the laptop to that address tests *direct* UCL IP reachability. Neither result should be confused with the other.


## iPhone Shortcut through the relay

The relay also makes the Pi's token-protected HTTP controls reachable when the
iPhone and Pi are on different networks, including UCL eduroam. Use the same
bearer token that the Shortcut previously sent to the Pi on the LAN; the relay
passes the `Authorization: Bearer` header to the loopback service unchanged.

Shortcut URLs use the public relay prefix, for example:

```text
https://your-relay.your-account.workers.dev/pi/shutdown
https://your-relay.your-account.workers.dev/pi/delay
https://your-relay.your-account.workers.dev/pi/delay/increase
```

Query strings are preserved. The route accepts only `GET` and `POST`, and only
`shutdown` or `delay`, optionally followed by one lowercase/hyphenated child path.
Request and response bodies are capped at 64 KiB. The relay adds no separate
authentication layer because the loopback HTTP service continues to enforce
the existing token. These URLs work from any network while the admin agent and
Pi HTTP service are online.

## Live proof (20 Nov 2026)

- **Agent host:** Raspberry Pi Zero W (armv6, 512 MB) on UCL eduroam (PEAP/MSCHAPv2; password stored only in the Pi's root-only NetworkManager profile). The lyrics services that auto-shut the Pi down are disabled.
- **Result:** with the Cloud Run runtime routing through the Pi, the full suite passed with no Cloudflare checkbox:
  - courses (14) in 14.2 s;
  - COMP0203 outline (11 sections) in 0.5 s;
  - resources (48 files, including past-test folders) in 6.5 s;
  - 2025 Test 2 paper read in 4.0 s;
  - 17 Panopto recordings in 6.5 s;
  - 28 Oct transcript (35k characters) in 8.8 s.
- **Without the Pi:** the same Cloud Run instance faced Cloudflare's interactive "Verify you are human" check on Moodle pages and its data endpoint.
- **Not routed through the Pi:** Panopto's CDN and Moodle's S3 file storage go direct. They are not challenged, and piping them through a Pi Zero made transcripts time out.
- **Requirement:** the Pi must stay powered and on a network. The switch script `/usr/local/sbin/ucl-eduroam-switch` falls back to the hotspot only when an HTTP 204 connectivity check fails.
