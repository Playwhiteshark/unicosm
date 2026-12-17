# Hosting options for an always-on connector

## Requirement

Assistants should keep working when the student's own computer is off, ideally at **$0 recurring cost**. The relay Worker alone does this (Option 0), including lecture recordings where the university lets students create a Panopto API client. Otherwise recordings need the connector to run somewhere (see [`RUN-MODES.md`](./RUN-MODES.md), mode 3), and that place has to hold the credential-equivalent browser state and the document cache.

```text
assistant
  -> Cloudflare OAuth/MCP relay
  -> connector runtime (helper or HTTPS server)
  -> stdio Unicosm
  -> Moodle / Students' Union / ReadingLists / Primo / Discovery
```

Free-tier allowances change. Treat the figures below as a snapshot to re-check with each provider before relying on them.

## Summary

No managed free container host gives all three of these without qualification:

1. enough RAM for Chromium/Playwright;
2. durable local disk;
3. guaranteed always-on execution.

The realistic $0 options split into two families:

- **free VM with persistent disk**: smallest change, but the provider may reclaim idle free capacity;
- **scale-to-zero serverless compute + external storage**: stronger cost model and no always-on VM, but state must live outside the container.

The worked example in this repository is Google Cloud Run ([`CLOUD-RUN.md`](./CLOUD-RUN.md)). UCL Moodle returns a Cloudflare managed challenge (`403`, `cf-mitigated: challenge`) to non-browser clients that use a Moodle session cookie, so browser-session Moodle needs a real browser. The Moodle app token avoids that: Moodle's web-service API works over plain HTTPS, including from a Cloudflare Worker. Panopto recordings still need a browser.

## Option 0: the relay Worker only (no computer)

The relay Worker answers Moodle (app token), the Students' Union (session cookies after a pasted sign-in, plain HTTPS), lecture recordings (Panopto's API with the student's own API client), the timetable, reading lists, library tools, study spaces, repository records and a document cache itself, with sign-ins and cached text in a Durable Object in the student's own Cloudflare account. It runs on the Workers Free plan and is deployed from a phone with the "Deploy to Cloudflare" button. Recordings need a computer only where the university doesn't let students create Panopto API clients. See [`RUN-MODES.md`](./RUN-MODES.md#cloudflare-only-no-computer).

## Option 1: free VM with persistent disk (Oracle Cloud Always Free A1)

Oracle's Always Free allocation includes Ampere A1 capacity equivalent to **2 OCPUs and 12 GB RAM** in total, plus **200 GB** of block/boot storage in the home region. One Ubuntu ARM64 VM with about 1 OCPU and 3-6 GB RAM is ample for this connector. Playwright supports Linux ARM64 Chromium.

The `helper` mode runs there unchanged: it makes an outbound WebSocket to the relay, so the VM needs no public application port.

```text
Cloudflare relay
  <- outbound WebSocket - VM -> unicosm helper -> Playwright/Chromium
```

Browser storage state and the document cache live on the VM's encrypted boot/block volume.

Limitations:

- Oracle states that idle Always Free compute may be **reclaimed** (an A1 instance is idle over a 7-day period when CPU, network and memory use stay below documented thresholds). This is a $0 VM, not an SLA, and artificial load to defeat the policy is not a solution.
- Free capacity can be unavailable in a home region (`out of host capacity`).
- Most users need a mobile number and a credit card to create the account. Provision only resources explicitly marked Always Free eligible.

[`history/OCI-HOSTED-SPIKE.md`](./history/OCI-HOSTED-SPIKE.md) is the original runbook, and `deploy/oci` has the compose file.

## Option 2: Google Cloud Run + external state

Cloud Run request-based services scale to zero. The free tier for request-based services includes 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests per month; with `min-instances=0`, idle time is not billed. A personal connector that starts Chromium only for actual tool requests is plausibly far below those quotas, but measure it.

Cloud Run's filesystem is disposable, so browser state is kept in a private Cloud Storage object and the document cache is per-instance. Calls arrive as HTTPS requests from the relay instead of over a long-lived WebSocket. Cold starts and Chromium startup add latency, and Cloud Run IP addresses are challenged by Cloudflare unless an [egress agent](./HOME-EGRESS.md) is used.

Advantages: independent of the student's computer, no idle VM to reclaim, scales to zero, small state that can be tightly scoped. Costs: a storage adapter for auth state, request/response transport, and usage/egress monitoring against the quota.

## Rejected $0 candidates

- **Render Free**: 512 MB, spins down after inactivity, ephemeral filesystem, no persistent disk on free instances.
- **Koyeb Free**: 512 MB RAM and 0.1 vCPU, scales to zero, cannot attach a persistent volume.
- **Cloudflare Containers** (for a browser on Cloudflare): not available on the Workers Free plan.
- **Google Compute Engine e2-micro**: about 1 GB RAM is too tight for Chromium, Node and Xvfb, and the free regions are in the US.
- **GitHub Actions**: job runners, not a supported always-on private service.
- **Student credits (Azure, Heroku and similar)**: time- or credit-limited, so not a lasting $0 home.
- **Railway, Fly.io, Hetzner, paid Render workers**: simple, but they need recurring spend.

## Authentication state under hosting

Sign-in produces provider-scoped Playwright `storageState` (and the Moodle app token). The hosted runtime restores it; when a session expires, the student signs in again locally and `unicosm server-push` replaces the hosted copy, or signs in through a private sign-in link served by the runtime (see [`AUTH.md`](./AUTH.md) and [`CLOUD-RUN.md`](./CLOUD-RUN.md)). The uploaded state is **credential-equivalent secret material**: it must never be committed, pasted into issues or chat, or logged.

## Security baseline for a hosted runtime

The hosted version keeps the same narrow provider/tool boundaries and adds these deployment controls:

- no public connector/admin port unless strictly required;
- outbound-only connection from helpers;
- SSH restricted to explicit administration and keys only;
- provider storage-state files treated as credentials;
- secrets supplied outside Git;
- no raw cookie/session values in application logs;
- encrypted persistent storage;
- minimal provider-scoped auth state, not ordinary browser profiles;
- document cache remains derived/disposable and contains no authenticated source URLs;
- backups, if enabled, inherit the same credential sensitivity;
- revocation deletes hosted Moodle/Union state as well as any local copy.

## Sources

- Oracle Always Free resources: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- OCI Block Volume security/encryption: https://docs.oracle.com/en-us/iaas/Content/Security/Reference/blockstorage_security.htm
- Playwright Docker documentation: https://playwright.dev/docs/docker
- Google Cloud Run pricing: https://cloud.google.com/run/pricing
- Google Cloud Run billing settings: https://docs.cloud.google.com/run/docs/configuring/billing-settings
- Google Compute Engine free tier: https://docs.cloud.google.com/free/docs/free-cloud-features
- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Cloudflare Workers / Durable Objects pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Render free services: https://render.com/docs/free
- Koyeb instances: https://www.koyeb.com/docs/reference/instances
- Cloudflare Containers pricing: https://developers.cloudflare.com/containers/platform/pricing/
- GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
