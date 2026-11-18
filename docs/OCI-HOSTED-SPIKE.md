# OCI hosted companion spike

## Purpose

This is the first live deployment experiment for the **$0 recurring-cost, laptop-independent** UCL Study Connector.

It deliberately answers one question before we add more infrastructure:

> Can the existing Moodle and Students' Union provider-scoped Playwright sessions run from an OCI Ampere A1 ARM64 VM and continue serving the existing Cloudflare relay while the Windows laptop is off?

The spike does **not** redesign the relay, add remote desktop, or upload the ordinary local Edge profiles.

## What is implemented in the repository

- `Dockerfile.hosted` pins the official Playwright `v1.63.0-noble` image used by the project's `playwright-core 1.63.0` dependency.
- Linux defaults to Playwright's `chromium` channel; Windows still defaults to `msedge`.
- Moodle remains headed and runs under Xvfb inside the container.
- Hosted browser containers use an init process and the host IPC namespace, matching Playwright's recommended Docker configuration for Chromium.
- `/data` holds only the hosted provider storage states plus the derived document cache.
- `deploy/oci/docker-compose.yml` exposes **no inbound application port** and reconnects the existing `DeviceCompanion` outbound to the Cloudflare relay.
- `deploy/oci/bootstrap.sh` prepares an Ubuntu ARM64 VM with Ubuntu's `docker.io` and `docker-compose-v2` packages.
- `deploy/oci/verify-private-providers.sh` builds the exact hosted image, runs a secret-safe preflight, then exercises the compiled Moodle and Students' Union MCP verifiers using the same init/IPC container settings as production.
- Primo is intentionally disabled in this first compose profile. The spike is about private browser state portability; `uvx` packaging is a separate acceptance item.

The Docker build context explicitly excludes `.local`, `.env*`, credential directories and browser/session directories. Provider cookies must never enter an image layer or CI artifact.

## Container process and IPC requirement

The first CI version built the image successfully but the headed Chromium smoke hung when the container was started without an init process and with an isolated shared-memory setup.

The smoke was then aligned with Playwright's documented Docker recommendations:

```text
--init
--ipc=host
```

With those settings, CI successfully launched the project's configured Linux `chromium` channel in headed mode under Xvfb, created a page, completed a DOM/title round-trip, and shut the browser down cleanly. Re-running the same test with the configured channel also passed, so there is no evidence that `channel: "chromium"` itself is the problem.

The OCI verifier therefore uses `docker run --init --ipc=host`, and the long-running Compose service uses:

```yaml
init: true
ipc: host
```

Do not remove these settings merely because Chromium sometimes starts without them; they are part of the tested hosted runtime configuration.

## OCI instance

Use an **Always Free eligible `VM.Standard.A1.Flex`** instance in the tenancy's home region.

A practical single-connector spike shape is:

```text
Shape:       VM.Standard.A1.Flex
CPU:         2 OCPUs
Memory:      8 GB
Image:       Ubuntu 24.04 LTS ARM64
Boot volume: 50 GB
```

That remains inside the Always Free A1 allowance documented for an Always Free tenancy: 2 OCPUs / 12 GB RAM total and 200 GB total boot/block storage. Do not provision non-Always-Free compute, a paid load balancer, managed database, or other paid resource for this experiment.

The home region cannot be treated as disposable: Always Free A1 capacity is region-dependent and Oracle documents possible `out of host capacity` errors.

## Network boundary

The connector itself needs only outbound HTTPS/WSS access.

Do **not** open 80, 443, VNC, noVNC, Playwright debugging, or an application port on the VM.

For administration, allow SSH with a key. Prefer restricting TCP 22 in the OCI network security rules to the current administration IP rather than `0.0.0.0/0` where practical.

## 1. Bootstrap the VM

SSH into the Ubuntu VM, clone the private repository using the user's normal GitHub access, and run:

```bash
cd ~/UCL-Study-Connector
git switch main
git pull
bash deploy/oci/bootstrap.sh
```

Reconnect after the bootstrap if it added the Ubuntu user to the `docker` group.

Verify:

```bash
uname -m
# aarch64

docker version
docker compose version
```

## 2. Refresh the two local provider sessions first

On Windows, only if the existing states are stale:

```powershell
npm run auth:moodle-browser
npm run auth:union-browser
```

Complete UCL/Microsoft authentication normally in the local browser. Do not copy the full Edge profile to OCI.

The only provider credential artifacts needed by the hosted runtime are:

```text
.local/moodle-browser-storage-state.json
.local/union-browser-profile/storage-state.json
```

They are credential-equivalent secrets even though the identity-provider profile state is excluded.

## 3. Transfer provider state over SSH

From the repository root on Windows, replace `OCI_HOST` with the VM address:

```powershell
scp .\.local\moodle-browser-storage-state.json `
  ubuntu@OCI_HOST:/srv/ucl-study/data/moodle-browser-storage-state.json

scp .\.local\union-browser-profile\storage-state.json `
  ubuntu@OCI_HOST:/srv/ucl-study/data/union-browser-profile/storage-state.json
```

Do not upload either file to GitHub, ChatGPT, object storage, a paste service, or a CI artifact.

The companion also needs its existing three relay values. Create a **temporary file containing only those three variables**, transfer it over the same SSH channel, and remove the local temporary copy. Do not upload the whole project `.env`.

Conceptually the remote file is:

```text
/srv/ucl-study/secrets/relay.env
```

with only:

```text
UCL_RELAY_WS_URL=...
UCL_RELAY_ACCOUNT_ID=...
UCL_RELAY_DEVICE_TOKEN=...
```

Then on OCI:

```bash
chmod 600 /srv/ucl-study/data/moodle-browser-storage-state.json
chmod 600 /srv/ucl-study/data/union-browser-profile/storage-state.json
chmod 600 /srv/ucl-study/secrets/relay.env
```

No password, MFA response, Microsoft browser profile, Moodle sesskey, or ordinary Edge profile belongs on the VM.

## 4. Run the decisive provider-state test

On OCI:

```bash
cd ~/UCL-Study-Connector
bash deploy/oci/verify-private-providers.sh
```

This performs, in order:

1. native image build on the A1 VM;
2. hosted preflight checking ARM/Linux browser availability, persistent paths and state presence without printing secrets;
3. a Moodle MCP verifier under headed Chromium + Xvfb;
4. a Students' Union MCP verifier under Chromium.

All verification containers run with the same init/host-IPC behavior used by the long-running service.

Success means the two locally-issued provider states are still accepted when requests originate from the OCI host. That is the important IP/session-portability result.

If Moodle or Union redirects to login, stop. Do **not** add cookie workarounds or automated credential replay. Record which provider failed and move to a proper hosted re-auth design only for that provider.

## 5. Start the outbound companion

If both private providers pass:

```bash
cd ~/UCL-Study-Connector
docker compose -f deploy/oci/docker-compose.yml up -d --build

docker compose -f deploy/oci/docker-compose.yml ps
docker compose -f deploy/oci/docker-compose.yml logs --tail=100 companion
```

Expected behavior is a successful outbound relay connection. There is no inbound connector URL to visit.

The container uses:

```text
/srv/ucl-study/data                         -> /data
/srv/ucl-study/secrets/relay.env            -> environment only
/data/moodle-browser-storage-state.json     -> Moodle reusable state
/data/union-browser-profile/storage-state.json -> Union reusable state
/data/document-cache                        -> disposable derived cache
```

## 6. Laptop-off acceptance

After the OCI companion is connected:

1. fully stop the local Windows companion;
2. preferably power the laptop off so there is no ambiguity about which provider runtime answered;
3. from ChatGPT on another device, invoke UCL Study Connector and request a private Moodle read such as enrolled courses;
4. request a private Students' Union read such as memberships/bookings;
5. confirm both responses arrive through the existing plugin/relay path.

Only after this step may the project claim **laptop-independent private provider access is proven**.

## Session refresh after the spike

Replacing a storage-state file while the hosted connector already has an old browser context open will not refresh that live context. After a future local re-auth and SSH state replacement, restart the companion:

```bash
docker compose -f deploy/oci/docker-compose.yml restart companion
```

The long-term convenience command can wrap local auth + SSH replacement later. Do not add a public upload endpoint merely to avoid one SSH transfer.

## Revocation

To revoke hosted access immediately:

```bash
docker compose -f deploy/oci/docker-compose.yml down
rm -f /srv/ucl-study/data/moodle-browser-storage-state.json
rm -f /srv/ucl-study/data/union-browser-profile/storage-state.json
rm -f /srv/ucl-study/secrets/relay.env
```

Also rotate the relay device token if the VM itself may have been compromised.

## Cost and reliability acceptance

This architecture is acceptable only while it remains genuinely $0.

During the spike:

- use only resources carrying the Always Free eligibility marker;
- keep A1 OCPU/RAM and boot/block totals within the current Always Free allowance;
- do not create artificial traffic merely to defeat Oracle's idle-reclamation policy;
- observe whether the VM is reclaimed or capacity becomes operationally painful;
- if that makes the experience unreliable, stop polishing VM-specific infrastructure and move to the Cloud Run + external-state fallback described in `HOSTING.md`.

## Current proof status

Repository build/typecheck/tests: **proven in CI**.

Hosted Playwright image build on Linux x64: **proven in CI**.

Configured headed `chromium` launch under Xvfb with init + host IPC: **proven in CI**.

Playwright official Linux ARM64 support: **documented upstream**.

Native OCI A1 ARM64 image build: **not yet run**.

Moodle state accepted from OCI IP: **not yet proven**.

Students' Union state accepted from OCI IP: **not yet proven**.

ChatGPT private reads with Windows laptop off: **not yet proven**.

Production-relay observation on 18 November 2026: after the measured Windows companion was fully stopped, one other companion continued serving `connector_status`. That remaining runtime returned authenticated `union_status` and a clean reauthentication-required Moodle failure. This preserves the Students' Union path but does **not** identify the runtime as OCI or satisfy the native A1/source-IP/laptop-off acceptance. Starting the Windows companion concurrently produced the expected invalid-session-count refusal, confirming the single-device cutover guard.

The live acceptance remains blocked on identifying/administering the intended OCI host, refreshing Moodle state through explicit user-driven SSO, securely transferring only the provider-scoped state, and performing the powered-off-laptop checks. No provider credential or relay secret was copied into Git, CI, issue output, or measurement logs.

Do not collapse those last three into "works in the cloud" until the live spike has actually passed.

### Continuation handoff — 18 November 2026

- Implementation is on short-lived branch `feature/unattended-runtime`, commit `62cdc57`, in PR #58. Both GitHub checks (`build-test` and `hosted-image`) passed. The PR is intentionally unmerged until the live target-host review and acceptance are complete.
- Windows verification passed: clean install, typecheck, 50 deterministic tests, build, headless expired-auth behavior, idle-memory sampling, clean companion shutdown and the single-device cutover guard. The Students' Union integration remained authenticated through the non-Windows companion observation.
- Oracle verification has **not** passed: no OCI instance was provisioned or identified, no native A1 ARM64 build was run, no provider state was deployed to an OCI source IP, and no powered-off-laptop private read was performed.
- The official Codex browser extension was installed and enabled in the user's existing Brave profile, and the OCI console sign-in page was opened there. Authentication/MFA and all account-specific console work were deliberately left to the user; no cloud-account identifier, password, MFA value, cookie, private key or provider state was captured.
- The next operator should resume at OCI console authentication, then follow this runbook from section 1. Provision only resources explicitly marked Always Free eligible, preserve the existing relay pairing and Students' Union state, and record Windows and OCI results separately in Issue #56 before merging PR #58.

## References checked 17 September 2026

- Oracle Always Free resources: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- OCI Arm-based compute: https://docs.oracle.com/en-us/iaas/Content/Compute/References/arm.htm
- Playwright Docker images and recommended `--init` / `--ipc=host` configuration: https://playwright.dev/docs/docker
- Playwright browser/channel behavior: https://playwright.dev/docs/browsers
- Docker Compose service `init`/`ipc` configuration: https://docs.docker.com/reference/compose-file/services/
- Ubuntu 24.04 `docker-compose-v2` ARM64 package: https://packages.ubuntu.com/noble/arm64/docker-compose-v2
