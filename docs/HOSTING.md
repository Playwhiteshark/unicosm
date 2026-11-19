# Hosted connector research

## Requirement

The production connector must work when the user's Windows laptop is off **and must have a $0 recurring hosting cost**.

That changes the earlier hosting decision. Railway, Fly.io, Hetzner and paid Render workers are no longer candidates for production even if they are operationally simple, because they require recurring spend.

The current local architecture is still useful as the implementation base:

```text
ChatGPT
  -> Cloudflare OAuth/MCP relay
  -> paired connector runtime
  -> stdio UCL Study Connector
  -> Moodle / Students' Union / ReadingLists / Primo / Discovery
```

The deployment question is where the paired connector runtime lives and how its credential-equivalent browser state and document cache persist.

## Current decision (19 November 2026)

Oracle Cloud account creation proved impractical, so the production target is now **Google Cloud Run (scale-to-zero) with headed Chromium**. The design is in [`CLOUD-RUN.md`](./CLOUD-RUN.md). A browser-free Cloudflare-only runtime was tested and rejected: UCL Moodle returns a Cloudflare managed challenge (`403`, `cf-mitigated: challenge`) to non-browser clients even with a valid session cookie. Hugging Face Spaces now requires a paid plan for Docker Spaces. The OCI sections below are kept as background.

## Research conclusion

There is **no managed free container host we found that simultaneously gives us all three of these without qualification**:

1. enough RAM for Chromium/Playwright;
2. durable local disk;
3. guaranteed always-on execution.

The realistic $0 options split into two families:

- **free VM with persistent disk**: smallest code change, but the provider may reclaim idle free capacity;
- **scale-to-zero serverless compute + external free storage**: stronger cost model and no always-on VM requirement, but requires a provider-runtime/storage refactor.

For this project, the implementation order should therefore be:

1. **Primary spike: Oracle Cloud Always Free Ampere A1 VM** because it preserves the existing companion almost unchanged and provides enough RAM plus persistent disk at $0.
2. **Fallback design: Google Cloud Run request-based container + Cloudflare R2/Durable Object storage** if Oracle capacity/reclamation makes the VM unreliable in practice.

Do not build against Railway unless the $0 requirement is explicitly relaxed.

## Option 1 — Oracle Cloud Always Free A1 VM

Oracle's current Always Free documentation says Always Free resources remain free for the life of the account. As of September 2026, the free Ampere A1 allocation is **1,500 OCPU-hours and 9,000 GB-hours per month**, equivalent for an Always Free tenancy to **2 OCPUs and 12 GB RAM total**, plus **200 GB total Always Free block/boot storage** in the home region.

That is ample for this connector. A sensible initial shape is one Ubuntu ARM64 VM with roughly **1 OCPU and 3–6 GB RAM**, leaving headroom inside the free allocation.

Playwright is not a blocker on ARM64. Current Playwright builds support Linux ARM64 Chromium, and Playwright's Docker build machinery supports `linux/arm64` images. We should still pin the project's Playwright version and run a real Moodle/Union acceptance test before calling ARM64 production-proven.

### Why it fits the existing code

The existing `DeviceCompanion` can continue to make an outbound WebSocket connection to the Cloudflare relay and launch the existing stdio connector. The VM therefore needs no public application port for normal operation.

```text
Cloudflare relay
  <- outbound WebSocket - OCI VM
                         -> DeviceCompanion
                         -> stdio connector
                         -> Playwright/Chromium
```

Persistent browser storage state and `.local/document-cache` can live on the VM's normal encrypted boot/block volume. OCI documents that block and boot volumes are encrypted at rest with AES-256 by default.

### Important limitation: free instances may be reclaimed

Oracle explicitly states that idle Always Free compute instances **may be reclaimed**. For an A1 VM, Oracle considers an instance idle over a 7-day period when all of the documented CPU, network and memory utilization conditions remain below the specified thresholds.

This means OCI Always Free is a **$0 VM, not a contractual always-on SLA**. We must not hide this limitation or invent artificial load merely to defeat the provider's idle policy.

The decisive production spike is therefore not only "does Chromium run?" but:

```text
1. provision an Always Free A1 VM within the current 2 OCPU / 12 GB limit
2. run the connector continuously for at least a normal usage window
3. verify Moodle and Union private reads with the laptop powered off
4. observe whether the tenancy/instance remains available without artificial keep-alive load
5. document recovery if Oracle reclaims the VM
```

As of 18 November 2026, repository/CI browser-image proof is complete and the production relay retains one non-Windows companion when the measured Windows process tree is stopped. That runtime authenticated Students' Union state but reported expired Moodle state. Its host identity and native OCI A1 provenance were not safely available from the relay, so this observation is not counted as OCI or laptop-off acceptance. Follow `OCI-HOSTED-SPIKE.md` and Issue #56 for the remaining live evidence.

Oracle also warns that Always Free capacity can be unavailable in a home region (`out of host capacity`). That is another reason to keep the serverless fallback documented.

### Account/cost caveat

Oracle says most users need a mobile number and credit card to create the account, but the card is not charged unless the account is upgraded. If we use OCI, we should provision **only resources explicitly marked Always Free eligible** and stay within the documented free allocation.

## Option 2 — Google Cloud Run + Cloudflare storage

If the VM proves operationally unreliable, the cleaner free architecture is to stop requiring an always-on process at all.

Cloud Run request-based services can scale to zero. Google's current free tier for request-based Cloud Run includes **180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests per month**. With `min-instances=0`, idle time is not billed. A personal study connector that starts Chromium only for actual tool requests is plausibly far below those compute quotas, but this must be measured rather than assumed.

Cloud Run's filesystem is disposable, so credential-equivalent browser state and the document cache cannot remain as ordinary local files. That is the main refactor.

A possible topology is:

```text
ChatGPT
  -> Cloudflare OAuth/MCP Worker
  -> authenticated request
  -> Cloud Run connector service (scale to zero)
       -> restore encrypted Moodle/Union storage state
       -> run existing provider logic / Chromium
       -> write updated derived cache
  -> Cloudflare R2 / Durable Object storage
```

Cloudflare's current free tiers are sufficient for this project's tiny state footprint: R2 includes **10 GB-month storage, 1 million Class A writes and 10 million Class B reads per month**, while SQLite-backed Durable Objects are available on Workers Free. The existing relay already uses Cloudflare, so this does not introduce another always-on service.

### Advantages

- laptop-independent;
- no idle VM to reclaim;
- scales to zero;
- free quotas are much larger than expected personal usage;
- persistent state can be tightly scoped and encrypted before storage;
- no public remote desktop is required if local re-auth state transfer works.

### Costs/risks

- materially more code than the VM approach;
- the file-backed cache abstraction must gain an object/storage backend;
- auth-state load/save must become an explicit secure storage adapter;
- the long-lived outbound companion WebSocket no longer fits naturally, so the relay-to-provider transport needs to become request/response instead of "paired device is continuously connected";
- cold starts and Chromium startup add latency;
- Google Cloud free tier is quota-based rather than a dedicated always-free VM, so usage and egress still need budget/usage monitoring.

This is the **best architectural fallback**, not the first implementation spike.

## Rejected $0 candidates

### Render Free

Render's free web service is 512 MB, spins down after 15 minutes without inbound traffic, has an ephemeral filesystem, and does not allow a persistent disk on free instances. Free background workers are not the right persistent stateful Chromium host. It does not satisfy this connector's browser + durable-auth requirements.

### Koyeb Free

Koyeb's Free Instance provides 512 MB RAM and 0.1 vCPU, scales to zero after inactivity, cannot be used as a Worker Service, and cannot attach a persistent volume. It is too small and has the wrong persistence model.

### Cloudflare Containers

Cloudflare Containers are not available on the Workers Free plan; current container compute is included with the $5/month Workers Paid plan. This fails the hard $0 requirement before persistence is considered.

### Google Compute Engine e2-micro

Google's perpetual Compute Engine free tier still includes one non-preemptible `e2-micro` in selected US regions with 30 GB standard persistent disk, but the VM has only about 1 GB RAM. Chromium + Node + Xvfb + the connector can perhaps be forced into that with swap, but it is too constrained to choose over OCI A1 and would put the service far from UCL.

### GitHub Actions

GitHub-hosted Actions are job runners, not a supported always-on private service. Private repositories also have a monthly included-minute quota. They remain CI, not hosting.

### GitHub Student Developer Pack / Azure / Heroku credits

Student credits are useful for experiments but are time- or credit-limited. Current GitHub Education offers include Azure credit and a Heroku monthly credit for a limited period. They do not satisfy a "free for the lifetime of the connector" architecture requirement.

## Authentication design under cloud hosting

The existing authentication probes already export provider-scoped Playwright `storageState` rather than requiring the original interactive Edge profile at runtime. That remains the preferred mechanism.

Target lifecycle:

```text
normal use:
  hosted runtime restores Moodle/Union provider-scoped storage state

session expires:
  user runs local interactive auth command
  -> UCL/Microsoft or Union login happens locally
  -> command exports provider-scoped storage state
  -> secure upload replaces hosted state
  -> hosted runtime resumes
```

The uploaded storage-state JSON is **credential-equivalent secret material** even though Microsoft/UCL identity-provider state is intentionally excluded. It must never be committed, pasted into GitHub issues/chat, or logged.

Before implementing a remote browser/noVNC flow, test whether locally-issued Moodle and Union sessions remain valid when used from the hosted provider's IP. If they do, a local-auth -> secure-state-upload flow is substantially simpler and safer than exposing a remote desktop.

## Security baseline for a hosted runtime

The hosted version must keep the same narrow provider/tool boundaries and add these deployment controls:

- no public connector/admin port unless strictly required;
- outbound-only companion connection for the VM spike;
- SSH restricted to explicit administration and keys only;
- provider storage-state files treated as credentials;
- secrets supplied outside Git;
- no raw cookie/session values in application logs;
- encrypted persistent storage;
- minimal provider-scoped auth state, not ordinary browser profiles;
- document cache remains derived/disposable and contains no authenticated source URLs;
- backups, if enabled, inherit the same credential sensitivity;
- revocation procedure must delete hosted Moodle/Union state as well as any local copy.

## Implementation decision gate

Do **not** perform the old Railway deployment spike.

The next implementation work should be a narrow OCI proof:

```text
A. add Linux/ARM64 browser portability without changing provider semantics
B. containerize or systemd-run the existing DeviceCompanion + stdio connector
C. persist `.local` on the VM
D. securely copy current provider-scoped auth state to the VM
E. prove Moodle + Union reads while the laptop is fully off
F. observe normal idle/restart behavior
```

If OCI cannot be provisioned reliably or is reclaimed often enough to damage the UX, stop investing in VM-specific polish and move to the Cloud Run + external-state design.

## Sources checked (17 September 2026)

- Oracle Cloud Infrastructure Free Tier: https://docs.oracle.com/iaas/Content/FreeTier/freetier.htm
- Oracle Always Free resources: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- OCI Block Volume security/encryption: https://docs.oracle.com/en-us/iaas/Content/Security/Reference/blockstorage_security.htm
- Playwright Docker documentation: https://playwright.dev/docs/docker
- Playwright Linux ARM64 browser registry/source: https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/server/registry/index.ts
- Google Cloud Run pricing: https://cloud.google.com/run/pricing
- Google Cloud Run billing settings: https://docs.cloud.google.com/run/docs/configuring/billing-settings
- Google Cloud Run filesystem/runtime model: https://docs.cloud.google.com/run/docs/overview/what-is-cloud-run
- Google Compute Engine Free Tier: https://docs.cloud.google.com/free/docs/free-cloud-features
- Cloudflare R2 pricing/free tier: https://developers.cloudflare.com/r2/pricing/
- Cloudflare Workers / Durable Objects pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Render free services: https://render.com/docs/free
- Koyeb instances: https://www.koyeb.com/docs/reference/instances
- Koyeb volumes: https://www.koyeb.com/docs/reference/volumes
- Cloudflare Containers pricing: https://developers.cloudflare.com/containers/platform/pricing/
- GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- GitHub Student Developer Pack: https://education.github.com/pack
