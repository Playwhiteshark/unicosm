# Always-on runtime on Google Cloud Run

## Why this design

This is a worked example of running Unicosm as an always-on server (`unicosm server`, [`RUN-MODES.md`](./RUN-MODES.md) mode 3b), so assistants keep answering when the student's own computer is off, at close to $0 a month. Google Cloud Run with scale-to-zero stays within the free tier for one student. Nothing in the program depends on Google: any host that serves HTTPS and can run the container works the same way. An Oracle Cloud Always Free VM is another option (an earlier plan, kept in [`history/OCI-HOSTED-SPIKE.md`](./history/OCI-HOSTED-SPIKE.md)).

If lecture recordings aren't needed, the relay Worker alone is enough and nothing has to run on Google: see [Cloudflare only](./RUN-MODES.md#cloudflare-only-no-computer). It reads Moodle with the app token and the Students' Union with session cookies over plain HTTPS.

What does not work:

- **Browser-session Moodle without a browser.** UCL Moodle sits behind a Cloudflare managed challenge. A plain request that carries a valid `MoodleSession` cookie gets `403` with `cf-mitigated: challenge` ("Just a moment..."). This also explains the earlier finding that headless browsers failed while headed ones worked. Recordings (Panopto through Moodle's LTI launch) therefore need a real headed Chromium, which this runtime provides. Getting around the challenge is out of scope.
- **Hugging Face Spaces.** Creating Docker Spaces now needs a paid PRO plan.

## Topology

```text
assistant (ChatGPT, claude.ai, ...)
  -> Cloudflare relay Worker (OAuth, /mcp)          unchanged public endpoint
       -> HTTPS POST /call   (Bearer RUNTIME_TOKEN)
  -> Cloud Run service "ucl-study-runtime" (min 0 / max 1 instances, <your-region>)
       -> stdio Unicosm (same code, same approved tool policy)
       -> headed Chromium under Xvfb -> Moodle / Union / ReadingLists / Primo / Discovery
       -> private Cloud Storage object: browser sign-in state
```

When `RUNTIME_URL` and `RUNTIME_TOKEN` are set as relay secrets, the relay sends every tool call to Cloud Run. Without them the Worker answers what it can itself once a university is chosen on its `/setup` page, and sends the rest to the paired device WebSocket (the helper); see [`CLOUDFLARE-RELAY.md`](./CLOUDFLARE-RELAY.md).

With a runtime configured, the relay stores **no** provider state. Browser sign-in state lives only in the runtime's Cloud Storage object. Only the runtime's dedicated service account can read or write that object, and it reaches Google APIs through the metadata server, so no key files exist.

## Sign-in lifecycle (student's computer off)

University sessions expire often, so the hosted state holds the full sign-in profile: Moodle, Students' Union **and Microsoft identity-provider cookies**. This is an explicit opt-in by the person running the server, so that re-login works while their own computer is off.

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
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\deploy.ps1 -ProjectId <your-project> -BillingAccount <billing-account-id> -RelayOrigin https://<relay-host>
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

### 4. Seed the sign-in state from your computer (once)

```powershell
unicosm signin recordings     # only if the dedicated profile is signed out
unicosm server-push
unicosm server-status
```

Then give the runtime the Moodle app token, so Moodle runs on the app API instead of the hosted browser (recordings and the Union still use the browser state):

```powershell
unicosm signin moodle
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\set-moodle-token.ps1 -ProjectId <your-project>
```

The token goes into the Secret Manager secret `ucl-moodle-token` (`ucl-moodle-token-<account>` with `-AccountId`) and the service gets it as `UCL_MOODLE_TOKEN`. Later `deploy.ps1` runs pick the secret up automatically. Rerun both commands when the token expires.

`unicosm server-push` copies cookies for UCL, Students' Union and Microsoft sign-in hosts from the connector's own dedicated profiles, never the normal browser profile. It prints counts and domains only.

After seeding, your computer is no longer needed. To start a sign-in without waiting for an error, run `unicosm server-link moodle` (or `union`).

## Switching from a helper to the server

Setting the relay secrets switches all calls to Cloud Run immediately. Stop any helper afterwards; it is no longer used.

To roll back to the helper, delete the relay secret:

```powershell
cd relay-worker
npx wrangler secret delete RUNTIME_URL
```

## Cost controls

- `--max-instances 1` and `--min-instances 0`: at most one container, and none while idle.
- Request-based billing: CPU is billed only while a call or sign-in WebSocket is in flight.
- Browsers close after 120 s idle, as locally.
- The image is built from `node:22-bookworm-slim` with Chromium only, to stay near the 0.5 GB Artifact Registry free tier. CI prints the compressed size.
- The optional `-BillingAccount` budget alert fires at the first cent of spend.

## Revocation

```powershell
gcloud storage rm gs://<your-project>-ucl-study-state/browser-state.json
gcloud run services delete ucl-study-runtime --region <your-region>
```

Then rotate the runtime token: delete the secret and re-run `deploy.ps1`, which creates a new token and updates the relay. Sign out of university/Microsoft sessions from the Microsoft account security page if the state might have leaked.

## What is verified

- **Unit tests** cover tokens, state merge, error mapping, input bounds, the host allowlist, relay forwarding, the child environment and Moodle resource handling.
- **CI** (`cloud-run-image` job) builds the image and smoke-tests it under Xvfb without host IPC: health, bearer check, stdio tool call, a public Primo search and a sign-in stream frame.
- **Deployment checks** after a deploy: the service is healthy, the state bucket is in use, the relay forwards tool calls to Cloud Run, and `moodle_courses` / `moodle_resources` / `moodle_read_resource` work from the Google IP.
- **Microsoft passkey prompts** cannot work in a remote browser, so the hosted browser hides WebAuthn and Microsoft falls back to the password and MFA flow.
- **Moodle display modes.** Embedded resources and force-download resources (for example PPTX) are both handled.
- **Not covered by automated checks:** silent refresh after a cloud Moodle session expires, and Students' Union sign-in from the cloud IP.

## Additional student accounts

`deploy.ps1 -AccountId <id>` deploys an isolated runtime for another consenting student (own service, bucket, service account and token secret; never writes `.env` or owner relay secrets). See [MULTI-ACCOUNT.md](MULTI-ACCOUNT.md).
