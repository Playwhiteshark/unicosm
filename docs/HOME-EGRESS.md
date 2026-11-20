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

The installer creates `/opt/ucl-egress/venv`, installs the pinned `websockets` dependency, and enables `ucl-egress-agent.service` as user `egress-user`. The service reconnects with exponential backoff capped at 60 seconds and logs only connection state, destination hostnames and per-stream byte counts.

To stop or inspect it:

```sh
sudo systemctl stop ucl-egress-agent
sudo systemctl status ucl-egress-agent
journalctl -u ucl-egress-agent
```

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
