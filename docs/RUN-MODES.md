# Ways to run it

There are three ways to run the connector, and each one adds to the one before. The code for each is in [`src/modes/`](../src/modes/index.ts), and `unicosm` starts any of them.

```text
1. Just this computer
   Claude Desktop / Claude Code / Codex / Cursor ──stdio──▶ unicosm serve ──▶ Moodle, Panopto, ...

2. Web and phone, while this computer is on
   claude.ai / ChatGPT / phone apps ──HTTPS──▶ relay (your Cloudflare Worker)
                                                  ▲
                         unicosm helper ──┘ (outbound WebSocket from this computer)
                                  └──▶ the same connector as mode 1

3. Always on
   claude.ai / ChatGPT / phone apps ──HTTPS──▶ relay
        either: unicosm helper on an always-on machine (outbound, like mode 2)
        or:     relay ──HTTPS──▶ unicosm server on an HTTPS host
```

## 1. Just this computer (`local`)

- **Run:** nothing by hand. Each assistant starts `unicosm serve` when it needs it and talks to it over stdin/stdout (MCP stdio).
- **Set up:** `unicosm setup` writes the assistant configs after asking, or prints snippets. By hand, the command is `node <clone>/dist/cli.js serve`.
- **Needs:** Node.js 22. A Chromium-family browser only for recordings and the Union.

## 2. Web and phone, while this computer is on (`helper`)

Web assistants can't start a program on your computer, so they need an address on the internet. That address is **the relay**, part of this project in [`relay-worker/`](../relay-worker). It runs on Cloudflare Workers (the free plan is enough) and:

- publishes the connector's tools at `https://<your-relay>/mcp`;
- signs assistants in with OAuth. You approve each new assistant once, with a pairing code that only you have;
- passes each tool call to your computer over a WebSocket that your computer opened, so your computer needs no open port;
- stores the OAuth grants it issues. It doesn't store university passwords, sign-ins or files.

**Set up:** `unicosm setup relay`.

1. Wrangler (Cloudflare's tool) signs in to your Cloudflare account in a browser window.
2. Setup creates the relay's storage and writes `<settings folder>/relay/wrangler.jsonc`, your copy of the Worker settings (kept with your settings, so updates don't lose it).
3. Setup makes three random secrets and deploys the Worker.
4. Setup saves the relay address, this device's token and the pairing code to your `settings.env`.

**Run:** `unicosm helper`. Setup can start it when you log in. Windows uses a Task Scheduler task, macOS a LaunchAgent and Linux a systemd user service. The login item runs the same command setup gives assistants, with `helper` in place of `serve` (for example `npx -y unicosm-mcp helper`, or `node <clone>/dist/cli.js helper`).

**Connect an assistant:** add a custom connector with the address `https://<your-relay>/mcp` (on claude.ai under Settings > Connectors, in ChatGPT under Settings > Apps). Enter the pairing code when the relay's approval page asks for it.

## 3. Always on (`server`)

This mode uses the same relay, but the connector runs on a machine that is always on, so assistants still work while your computer is off. The program does not care what that machine is. There are two ways to set it up:

**a. Helper on an always-on machine.** This is the simplest and needs no public address.

- Run `unicosm helper` on a home server, a Raspberry Pi 4 or 5, or a rented Linux box.
- You can use `Dockerfile.hosted`, which includes Chromium and Xvfb.
- Give it the same `UCL_RELAY_*` settings as your computer, and copy your settings folder (sign-ins included) to it, for example as the `/data` volume.

**b. HTTPS server.** Run `unicosm server` (`Dockerfile.cloudrun`) on any host that serves HTTPS. It needs:

| Setting | What it is |
|---|---|
| `PORT` | Port to listen on |
| `UCL_RUNTIME_TOKEN` | Shared secret. Set the same value as the relay's `RUNTIME_TOKEN` secret, and the server's URL as `RUNTIME_URL` |
| `UCL_PUBLIC_RELAY_ORIGIN` | Your relay's address, used in sign-in links |
| `UCL_HOSTED_STATE_FILE` *or* `UCL_HOSTED_STATE_BUCKET` | Where sign-in state is kept: a file on a persistent disk, or a Google Cloud Storage bucket |
| `UCL_MOODLE_TOKEN` | The Moodle app token, from your host's secret store |

This setup adds **sign-in links**. When the university asks you to sign in again, a tool error includes a private, short-lived link you can open on your phone.

`unicosm server-push` copies the recordings and Union sign-ins from this computer to the server.

### Worked examples (not requirements)

- [`deploy/cloud-run`](../deploy/cloud-run) and [`docs/CLOUD-RUN.md`](CLOUD-RUN.md): Google Cloud Run (scale-to-zero, within the free tier) with Secret Manager and a Cloud Storage bucket.
- [`deploy/oci`](../deploy/oci) and [`docs/history/OCI-HOSTED-SPIKE.md`](history/OCI-HOSTED-SPIKE.md): an Oracle Cloud VM running the helper container.
- [`deploy/home-egress`](../deploy/home-egress) and [`docs/HOME-EGRESS.md`](HOME-EGRESS.md): any always-on Linux machine at home (a Raspberry Pi works) that lends its internet connection when the university's sign-in blocks cloud addresses. It allows only the university's domains (`UNICOSM_EGRESS_HOSTS`, UCL by default).

Server setup itself (accounts, billing, CLIs and DNS) belongs to whichever host you pick. These examples show one way to do it.
