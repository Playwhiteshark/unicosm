# Always-on runtime on Google Cloud Run

## Why this design

The connector must answer when the Windows laptop is off and cost $0 a month. Oracle Cloud's Always Free VM (`OCI-HOSTED-SPIKE.md`) was the first plan, but its account sign-up proved impractical, so the runtime now targets Google Cloud Run with scale-to-zero.

We tested two cheaper-looking alternatives on 19 November 2026 and ruled them out:

- **No browser at all (Cloudflare Worker + plain HTTPS).** UCL Moodle sits behind a Cloudflare managed challenge. A plain request that carries a valid `MoodleSession` cookie gets `403` with `cf-mitigated: challenge` ("Just a moment..."). This also explains the earlier finding that headless browsers failed while headed ones worked. The runtime must therefore be a real headed Chromium. Getting around the challenge is out of scope.
- **Hugging Face Spaces.** Creating Docker Spaces now needs a paid PRO plan.

## Topology

```text
ChatGPT
  -> Cloudflare relay Worker (OAuth, /mcp)          unchanged public endpoint
       -> HTTPS POST /call   (Bearer RUNTIME_TOKEN)
  -> Cloud Run "ucl-study-runtime" (min 0 / max 1 instances, europe-west1)
       -> stdio UCL Study Connector (same code, same approved tool policy)
       -> headed Chromium under Xvfb -> Moodle / Union / ReadingLists / Primo / Discovery
       -> private Cloud Storage object: browser sign-in state
```

When `RUNTIME_URL` and `RUNTIME_TOKEN` are set as relay secrets, the relay sends every tool call to Cloud Run. Without them it falls back to the paired device WebSocket exactly as before, so the Windows companion keeps working.

The relay stores **no** provider state. Browser sign-in state lives only in the runtime's Cloud Storage object. Only the runtime's dedicated service account can read or write that object, and it reaches Google APIs through the metadata server, so no key files exist.

## Sign-in lifecycle (laptop off)

UCL sessions expire often, so the hosted state holds the full sign-in profile: Moodle, Students' Union **and Microsoft identity-provider cookies**. The user made this choice explicitly on 19 November 2026 so that re-login works with the laptop off.

1. A tool call fails with a Moodle or Union "not authenticated" error.
2. **Silent refresh.** The runtime opens the provider in a fresh headed browser that holds the stored cookies. Microsoft single sign-on normally completes with no interaction. If it does, the runtime saves the renewed cookies and retries the call once. A cooldown of at least 2 minutes applies per provider.
3. **Remote sign-in link.** If UCL or Microsoft wants a password or MFA, the tool error includes a private link (`https://<relay>/signin#t=...`):
   - it is valid for 15 minutes and is HMAC-signed by the runtime;
   - the token sits in the URL fragment, so it never appears in server logs;
   - opening it on any phone or computer shows a live view of the cloud browser. The user taps and types into the real UCL/Microsoft pages and completes MFA as normal.
4. When the provider page shows an authenticated session, the runtime saves the state, reloads the provider browsers and closes the window.

Guarantees and limits of the sign-in window:

- It can load only UCL, Students' Union, Microsoft sign-in and Cloudflare challenge hosts; every other request is aborted.
- It accepts only clicks, text insertion, a fixed set of keys, scrolling and Back. There is no URL bar.
- One window at a time, closed after 10 minutes.
- Keystrokes pass through the relay and runtime but are never logged, stored or inspected.
- A link is a capability: anyone holding an unexpired link can drive that window. It is shown only in the user's own assistant conversation.

The connector never automates, stores or replays a password or MFA value.

## One-time setup

### 1. Google Cloud account (user action)

Create a Google Cloud account and a project, and link a billing account. Google requires a payment method even for the free tier. Use the "Always Free" limits only:

- Cloud Run request-based: 180,000 vCPU-s, 360,000 GiB-s and 2 M requests per month;
- Artifact Registry: 0.5 GB;
- Cloud Build: 2,500 build-minutes per month;
- Secret Manager: 6 active versions.

### 2. Install and sign in to gcloud

```powershell
winget install --id Google.CloudSDK -e
gcloud auth login
```

### 3. Deploy

From the repository root (wrangler must already be logged in for the relay step):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\deploy.ps1 -ProjectId <project-id> -BillingAccount <billing-account-id> -RelayOrigin https://<relay-host>
```

The script is idempotent. It creates and configures:

- the APIs;
- an Artifact Registry repo that keeps only the newest image;
- a private bucket with uniform access and public-access prevention;
- the runtime service account;
- a random runtime token in Secret Manager, never printed;
- the Cloud Build image and the Cloud Run service;
- the relay secrets;
- local `.env` entries `UCL_RUNTIME_URL` and `UCL_RUNTIME_TOKEN`;
- an optional $1 budget alert.

### 4. Seed the sign-in state from the laptop (once)

```powershell
npm run auth:moodle-browser     # only if the dedicated profile is signed out
npm run hosted:push-state
npm run hosted:status
```

Then give the runtime the Moodle app token, so Moodle runs on the app API instead of the hosted browser (recordings and the Union still use the browser state):

```powershell
npm run auth:moodle-app
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\set-moodle-token.ps1 -ProjectId <project>
```

The token goes into the Secret Manager secret `ucl-moodle-token` (`ucl-moodle-token-<account>` with `-AccountId`) and the service gets it as `UCL_MOODLE_TOKEN`. Later `deploy.ps1` runs pick the secret up automatically. Rerun both commands when the token expires.

`hosted:push-state` copies cookies for UCL, Students' Union and Microsoft sign-in hosts from the connector's own dedicated profiles, never the normal browser profile. It prints counts and domains only.

After seeding, the laptop is no longer needed. To start a sign-in from the laptop instead of waiting for an error, run `npm run hosted:signin-link -- moodle` (or `union`).

## Cutover from the Windows companion

Setting the relay secrets switches all calls to Cloud Run immediately. Stop the Windows companion afterwards; it is no longer used:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\windows-companion.ps1 -Action Stop
```

To roll back to the companion, delete the relay secret:

```powershell
cd relay-worker
npx wrangler secret delete RUNTIME_URL
```

## Cost controls

- `--max-instances 1` and `--min-instances 0`: at most one container, and none while idle.
- Request-based billing: CPU is billed only while a call or sign-in WebSocket is in flight.
- Browsers close after 120 s idle, as on Windows.
- The image is built from `node:20-bookworm-slim` with Chromium only, to stay near the 0.5 GB Artifact Registry free tier. CI prints the compressed size.
- The optional `-BillingAccount` budget alert fires at the first cent of spend.

## Revocation

```powershell
gcloud storage rm gs://<project-id>-ucl-study-state/browser-state.json
gcloud run services delete ucl-study-runtime --region europe-west1
```

Then rotate the runtime token: delete the secret and re-run `deploy.ps1`, which creates a new token and updates the relay. Sign out of UCL/Microsoft sessions from the Microsoft account security page if the state might have leaked.

## Proof status

- **Unit tests:** 64/64 pass, covering tokens, state merge, error mapping, input bounds, the host allowlist, relay forwarding, the child environment and Moodle resource handling.
- **CI:** the `cloud-run-image` job builds the image and smoke-tests it under Xvfb without host IPC: health, bearer check, stdio tool call, a public Primo search and a sign-in stream frame. It **passes**.
- **Live deployment, 20 Nov 2026.** Project `<project-id>` in `europe-west1`:
  - Cloud Run is healthy and the state bucket is in use;
  - the relay forwards tool calls to Cloud Run;
  - a $1 budget alert is set;
  - Claude Code is connected through the relay's OAuth.
- **First cloud Moodle sign-in.** Microsoft required interactive sign-in from the new location. Its default passkey prompt cannot work in a remote browser, so the hosted browser hides WebAuthn. The user then completed sign-in through the private link, and the runtime saved the state.
- **Private Moodle reads from the Google IP: proven.** Through the cloud runtime:
  - `moodle_courses` (14 courses);
  - `moodle_resources` for COMP0202;
  - `moodle_read_resource` for the Week 5 Lecture 05 and Lecture 06 PDFs (about 7 s each).
- **Moodle display modes.** Real Week 5 files exposed two that are now handled: embedded resources, and force-download resources (PPTX).
- **Not yet observed:**
  - silent refresh after the cloud Moodle session expires;
  - a full laptop-powered-off ChatGPT read;
  - Students' Union sign-in from the cloud (its seeded session had expired).

## Additional student accounts

`deploy.ps1 -AccountId <id>` deploys an isolated runtime for another consenting student (own service, bucket, service account and token secret; never writes `.env` or owner relay secrets). See [MULTI-ACCOUNT.md](MULTI-ACCOUNT.md).
