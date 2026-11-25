# Multi-account hosting

Status (25 Nov 2026): **live with one additional account (`second-student`).** The
student connected from Claude Free (one custom connector), redeemed the
invitation and completed UCL sign-in. Tracked
by issue #72; its checklist stays open until the remaining live gates pass.

## What it is

One Cloudflare relay, one Google Cloud project and the existing Raspberry Pi
egress agent can serve more than one consenting UCL student. Each student
gets their own isolated Cloud Run runtime. Adding a student is provisioning,
not new provider code.

```text
ChatGPT (owner)   -- OAuth grant (owner)     --+
                                               +-- Worker -- owner runtime  -- owner bucket
ChatGPT (student) -- OAuth grant (second-student) --+       |   `- runtime B     -- bucket B
                                                       |
                                    EgressTunnel Durable Object (stream mux)
                                                       |
                                           existing outbound Pi agent
```

## Isolation model

| Layer | Owner | Additional account |
| --- | --- | --- |
| OAuth grant | pairing secret, `accountId = DEV_ACCOUNT_ID` | single-use, expiring invitation code bound to the account ID at `/authorize` |
| Routing | `RUNTIME_URL` / `RUNTIME_TOKEN` (unchanged) | `ACCOUNT_REGISTRY` Worker secret entry; unknown/disabled accounts fail closed, no owner fallback |
| Refresh | unchanged | `tokenExchangeCallback` refuses refresh once the account is disabled |
| Cloud Run | `ucl-study-runtime` | `ucl-rt-<id>` with its own service account |
| State | `<project>-ucl-study-state` | `<project>-ucl-state-<id>` (uniform access, public access prevention), only its own SA has access |
| Token | secret `ucl-runtime-token` | secret `ucl-runtime-token-<id>` |
| Sign-in link | `/signin#t=…`, now single use | `/signin/a/<opaque handle>#t=…`, token bound to the account ID, verified at the relay and the runtime |
| Egress | `/egress/client` with owner token | same endpoint with that runtime's own token; the Worker derives the connection identity from the token |

Invitation codes, sign-in link nonces and authorization failure counts are
kept in the `AuthLedger` Durable Object, not KV. It serializes each check, so
two concurrent uses of one code or link cannot both succeed, and a used link
stays used across runtime restarts and scale-to-zero. Ten failed pairing
attempts per IP lock that IP out for 15 minutes.

The account ID is read only from the OAuth grant props. Tool arguments and
client headers never select an account. The Worker strips any client-sent
`X-UCL-Egress-Connection` header and sets its own.

### Egress multiplexing

The Pi wire format, allowlist and TLS are unchanged; the Pi needs no update.
The Durable Object now allows one client socket per connection identity
(owner, each account, `admin`) instead of a single client. Each client picks
client-local stream IDs; the relay assigns a relay-unique wire ID in the
client range and rewrites OPEN/DATA/CLOSE in both directions. Agent frames go
only to the owning socket. Mappings live in socket attachments, so they
survive hibernation. Duplicate OPENs, client-sent OPEN_OK/OPEN_FAIL and IDs
in the relay-owned `/pi/*` range close the offending client. Each client is
capped at 128 concurrent streams and 1 MiB per frame. A reconnecting runtime
replaces only its own previous socket. A replacement Pi agent resets every
runtime client so they reopen their streams on the new agent. Disabling an account makes its next
OPEN close its socket.

Not implemented yet: explicit idle/open timeouts and byte-level fairness
between accounts. Cloudflare's WebSocket backpressure is the only flow
control. The Pi is a shared bottleneck.

### Trust you must explain to the student

Hosted remote sign-in streams the student's keystrokes, including their UCL
password and MFA, through infrastructure the operator controls (Worker,
Cloud Run). The operator's cloud admin access can read the runtime's saved
session state, which is credential-equivalent. TLS to UCL does not remove
this. Get informed agreement and check UCL's IT rules before enrolling
anyone. If the student needs confidentiality from the operator, they must
host their own connector instead.

## Operator: add a student

Run these in the owner's checkout on the owner's machine, with `gcloud` and
`wrangler` signed in.

1. Deploy the isolated runtime. It reuses the current image, writes nothing
   to `.env` and does not touch the owner's Worker secrets. `-Service` cannot
   be combined with `-AccountId`, and it refuses to update a service that
   belongs to another account or bucket:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\deploy.ps1 -ProjectId <project> -AccountId second-student
   ```

   This registers `second-student`, **disabled**, in the gitignored
   `.local/relay-accounts.json`. Add `-Build` whenever `runtime:latest` is
   older than the code being deployed: account mode reuses the image, and a
   runtime built before this feature mints owner-route sign-in links that the
   relay then refuses.
2. Mint the one-time invitation code (valid 7 days, printed once):

   ```powershell
   npx tsx tools/relay-accounts.ts invite second-student 7
   ```

3. Enable the account and push the registry to the Worker:

   ```powershell
   npx tsx tools/relay-accounts.ts enable second-student
   ```

   ```powershell
   npx tsx tools/relay-accounts.ts push
   ```

4. Deploy the Worker with this branch's code: `cd relay-worker; npx wrangler deploy`.
5. Send the code to the student privately (not over a channel others read).
   Each code works for one authorization only.

Check with `npx tsx tools/relay-accounts.ts list`.

## Student: connect on your own computer

The student needs no repository, install or Pi access, only a browser and a
ChatGPT plan that allows custom connectors (developer mode).

1. In ChatGPT, open **Settings → Apps & Connectors → Advanced** and turn on
   **Developer mode** if your plan requires it.
2. **Create** a connector. Use name `UCL Study`, MCP server URL
   `https://your-relay.your-account.workers.dev/mcp` and
   authentication **OAuth**.
3. ChatGPT opens the relay's **Connect UCL Study Connector** page. Paste the
   invitation code into **Pairing code** and choose **Authorize paired
   connector**. The code is then used up.
4. In a new chat with the connector enabled, ask e.g. "list my Moodle
   courses". The first call replies that UCL Moodle needs you to sign in,
   with a private link (valid 15 minutes, works once).
5. Open the link on any device. It shows a live view of your private cloud
   browser. Tap fields, type in the box below (tick **Hide what I type** for
   the password), and complete the normal UCL/Microsoft sign-in and MFA.
   Wait for **Signed in**.
6. Retry the request in ChatGPT. Repeat steps 4–6 for Students' Union
   tools if you use them.

If a link expires or the page closes, ask the assistant again for a new one.

## Revoke, rotate, delete

- **Pause:** `relay-accounts.ts disable <id>` then `push`. MCP calls, token
  refresh, sign-in links and new egress streams are refused right away.
- **Re-invite:** `invite <id>` then `push`. Old codes are replaced.
- **Rotate the runtime token:** add a new version of
  `ucl-runtime-token-<id>`, redeploy that service, re-run the deploy step
  (it re-registers the token), then `push`.
- **Delete:** `remove <id>` then `push`. Then delete the Cloud Run service,
  bucket `<project>-ucl-state-<id>`, secret `ucl-runtime-token-<id>` and
  service account `ucl-rt-<id>`. None of these steps touch owner resources.
- **Rollback the Worker:** `npx wrangler rollback` to the previous version.
  Owner state lives in the owner's bucket and is not affected.

## Acceptance gates before enrolling anyone

Verified in CI (synthetic): registry validation and fail-closed behaviour,
per-account routing and no owner fallback, invitation binding and expiry,
account-bound and single-use sign-in capabilities (relay and runtime agree),
colliding stream IDs demultiplexed, no broadcast, hibernation-safe mapping,
per-client stream cap, admin tool behaviour (`tests/multi-account.test.ts`,
`tests/egress-tunnel.test.ts`).

Verified live on 25 Nov 2026:
- owner Moodle reads work through the new Worker (before and after deploy);
- `second-student` runtime healthy with empty state (`cookieCount 0`), rejects calls without its token;
- `second-student` service account is the only member on its bucket and has no access to the owner bucket or secret, and no project-level roles;
- `second-student` reaches Moodle through the shared egress and gets Moodle's human check as expected for a fresh session;
- `second-student` sign-in links use `/signin/a/<handle>`; first use starts its cloud browser through the relay, reuse is refused (4403), and the same capability on the owner route is refused (4403);
- unknown sign-in handles return 404.

- `second-student` connected from Claude Free, redeemed its invitation, completed UCL sign-in through `/signin/a/<handle>`, and its runtime now holds its own session;
- owner and `second-student` `moodle_courses` calls issued together both succeeded, with different course counts (14 vs 15), i.e. separate sessions through the shared Pi egress. Student course content was not read by the operator.

ChatGPT Free cannot add custom MCP connectors; Free students should use Claude Free (Customize/Settings → Connectors → Add custom connector) or a paid ChatGPT plan that allows custom MCP servers.

Still needed live: Pi SSH and Shortcut routes after the Worker
deploy (not exercised, since Shortcut paths are shutdown controls); disable/re-enable B without disturbing the owner;
student consent and UCL rules confirmed.
