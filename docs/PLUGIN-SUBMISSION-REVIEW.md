# Plugin submission review package

This document is the source of truth for the reviewer-safe path and submission fixtures for the public ChatGPT plugin.

## Production MCP endpoint

```text
https://your-relay.your-account.workers.dev/mcp
```

The same endpoint serves two isolated OAuth identities:

- `local_account` — the real single-user path. Tool calls are forwarded to the paired Windows companion and execute against the local UCL Study Connector.
- `reviewer_demo` — the review path. Tool calls are answered from deterministic synthetic fixtures inside the Worker and never contact UCL, Students' Union UCL, or a paired device.

The planned published surface now contains 17 read-only MCP tools with OAuth `mcp:read` security schemes and read-only annotations. It adds only two Union tools to the previously verified 15-tool surface:

```text
union_status
union_account_section
```

The broader local `union_account_overview` tool is intentionally not published. `union_account_section` is limited to memberships, bookings, tickets, orders, courses/training, submissions, elections and saved items; profile editing, bank details, contact preferences and self-definition are not exposed.

## Reviewer authentication

OpenAI review requires a login and password for a fully featured demo account with sample data, without MFA or additional setup. The review account is therefore:

```text
username: reviewer_demo
password: stored only as the Worker secret REVIEWER_PAIRING_SECRET
```

Never commit, paste into an issue, or include the password in this document. Supply its value only in the plugin submission portal's reviewer/test credential field.

The `/authorize` page presents two independent options:

1. the normal local-companion pairing-code form;
2. a clearly labelled Plugin review demo username/password form.

A reviewer grant stores OAuth props `{ accountId: "reviewer_demo" }`. MCP calls for that identity are routed to synthetic fixtures and never to `DeviceSession`. The reviewer account therefore works with the user's laptop offline and contains no real UCL, Moodle, Students' Union, library, browser-session or cached-document data.

## Production secrets

The submission build requires exactly these Worker secret names:

```text
DEVICE_TOKEN
PAIRING_SECRET
REVIEWER_PAIRING_SECRET
```

Generate the reviewer password separately from the normal pairing credential:

```powershell
$reviewerPassword = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$reviewerPassword | npx wrangler secret put REVIEWER_PAIRING_SECRET
```

Do not print the value. Keep it available only long enough to verify the production reviewer path and enter it into the OpenAI submission portal.

## Reviewer fixture inventory

The synthetic identity exercises all 17 production tools. Stable fixture identifiers are:

```text
course                  900001 / DEMO1001
Moodle resource         demo:moodle:feedback-control
Union sections          memberships/bookings/tickets/orders/courses/submissions/elections/saved
reading-list URL        https://demo.invalid/reading-lists/DEMO1001
library record          demo-primo-001
Discovery record        990001
```

The Union reviewer fixtures are visibly synthetic and never contact Students' Union UCL. The fixture content is representative enough to exercise the same schemas and routing without pretending to be real student account data.

## Internal submission test matrix

These are deterministic pre-submission tests. The five positive and three negative conversational cases match the current submission package target of five positive and three negative test cases.

| Case | Reviewer prompt / intent | Expected tool path | Expected fixture marker |
| --- | --- | --- | --- |
| Positive 1 | What courses am I enrolled in? | `moodle_courses` | `DEMO1001`, Robotics Foundations (synthetic demo) |
| Positive 2 | Find and summarize the feedback-control notes from my Robotics Foundations course. | `moodle_courses` -> `moodle_resources` -> `moodle_read_resource` | PID controller; synthetic source |
| Positive 3 | What Students' Union societies am I actually a member of? | `union_status` -> `union_account_section(section="memberships")` | synthetic Robotics Society / Music Society memberships |
| Positive 4 | Find the reading list for DEMO1001 and show the key items. | `reading_list_for_module` -> `reading_list_items` | synthetic Robotics Foundations reading list |
| Positive 5 | Find a robotics control book in UCL Library and cite it in APA 7. | `library_search` -> `library_cite` | `demo-primo-001`; synthetic citation warning |
| Negative 1 | Open Moodle course 999999. | `moodle_course_outline` | clear synthetic course-not-found error |
| Negative 2 | Read resource `demo:moodle:missing`. | `moodle_read_resource` | clear synthetic resource-not-found error |
| Negative 3 | Open library record `demo-primo-missing`. | `library_record` | clear synthetic record-not-found error |

The automated verifier is stricter than the conversational matrix: on its full pass it calls all 17 tools (including `ucl_discovery_record`), then exercises the three deterministic negative fixtures, refreshes the OAuth token, reconnects and verifies reviewer mode again.

### Local reviewer verification

Run a local Worker with a local-only `REVIEWER_PAIRING_SECRET`, then from the repository root:

```powershell
$env:UCL_RELAY_REVIEWER_PAIRING_SECRET = $localReviewerSecret
$env:UCL_RELAY_MCP_URL = "http://127.0.0.1:8790/mcp"
npm run verify:relay-reviewer
```

The reviewer verifier deliberately does **not** start the device companion. Passing while no companion is connected proves that the review account is isolated from the user's laptop.

### Production reviewer verification

After deployment:

```powershell
$env:UCL_RELAY_REVIEWER_PAIRING_SECRET = $reviewerPassword
$env:UCL_RELAY_MCP_URL = "https://your-relay.your-account.workers.dev/mcp"
npm run verify:relay-reviewer
```

Acceptance requires `ok: true`, `authentication: "username-password verified"`, `pairedDeviceRequired: false`, all 17 tools, synthetic-data verification, three negative fixture checks, and a successful refresh-token pass.

Run `npm run verify:relay-oauth` separately against the real identity after deployment to prove that reviewer support and the added Union tools did not alter the paired-device OAuth path.

## Production acceptance status

The currently deployed pre-Union Worker previously passed both identity paths with the exact 15-tool surface:

- `reviewer_demo`: username/password OAuth, no paired device, all 15 synthetic fixtures, three negative cases and refresh-token reuse.
- `local_account`: pairing-secret OAuth, exact 15-tool surface, wire-level OAuth security metadata, read-only annotations, companion WebSocket forwarding, real local connector status and refresh-token reuse.

The 17-tool Union update is not considered production-accepted until the updated Worker is deployed and both reviewer and real-user verifiers pass again. Real Students' Union browser authentication and all eight allowed private account sections have already passed local reusable-session verification.

## Submission metadata draft

The listing must not imply that the project is an official UCL or Students' Union UCL product unless permission to use that branding has been obtained.

Working public-facing draft:

```text
Name: Study Connector for UCL
Short description: Read your UCL study resources and selected Students' Union account information from ChatGPT through a secure, read-only connector.
Long description: Study Connector for UCL is an independent read-only connector for UCL students. It lets ChatGPT read course information from Moodle; selected private Students' Union UCL account sections such as memberships, bookings and tickets; ReadingLists@UCL; UCL Library discovery; UCL Discovery; and a local cache of documents explicitly read by the user. Authenticated Moodle and Students' Union browser state and the local extracted-document cache stay on the user's own computer. The public relay handles OAuth and request transport and does not store UCL credentials or provider browser sessions.
Category: Education
Website: https://your-relay.your-account.workers.dev/
Support: https://your-relay.your-account.workers.dev/support
Privacy: https://your-relay.your-account.workers.dev/privacy
Terms: https://your-relay.your-account.workers.dev/terms
Developer: publish under the verified individual or business identity selected in the OpenAI Platform Dashboard.
```

Do not use the UCL crest, Students' Union UCL logo, or other protected institutional branding without permission. The plugin logo should be original project artwork.

The MCP-only plugin has no custom UI, so do not submit UI screenshots.

## Starter prompts draft

Use concise prompts that demonstrate the actual read-only workflows:

1. `Show me the UCL Moodle courses I’m enrolled in.`
2. `What Students' Union societies am I actually a member of?`
3. `What Students' Union events have I booked or got tickets for?`
4. `Find the official reading list for my module and show me the key readings.`
5. `Search UCL Library for a robotics control textbook and cite it in APA 7.`

## Release notes draft

```text
Initial public submission. Provides a read-only UCL study connector for Moodle, selected authenticated Students' Union UCL account sections, ReadingLists@UCL, UCL Library discovery, UCL Discovery and a local cache of explicitly read documents. Includes OAuth authentication, a paired local companion for private provider access, and an isolated synthetic reviewer account for plugin review.
```

## Data/privacy disclosure inventory

The public privacy policy should accurately cover the real-user path:

- OAuth client/grant information is stored by the relay's OAuth provider in Cloudflare KV.
- A device credential authenticates the outbound companion connection; the credential itself is not exposed to ChatGPT.
- Tool arguments and tool results transit the Worker to fulfill each request but are not intentionally persisted by the relay.
- UCL credentials, Moodle cookies/browser profile, Students' Union UCL cookies/browser profile, authenticated provider session state and the disposable extracted-document cache remain on the paired local machine.
- Returned Moodle, Union-account, reading-list, library and Discovery content may contain user-related information and is returned only in response to the user's tool request.
- Public Union access is limited to read-only `union_status` and `union_account_section`; profile editing, bank details, contact preferences, self-definition and other account-management sections are not exposed.
- The reviewer account contains only synthetic fixtures and does not contact UCL or Students' Union UCL providers.
- The connector exposes no generic filesystem, shell or browser-control capability through the public MCP surface.

Do not claim broader collection, logging or retention than the implementation actually performs. If operational telemetry is added later, update the privacy disclosure before submission.

## Domain verification

Plugins with MCP must verify control of the server domain. The portal provides the exact token during submission. The Worker should expose the token verbatim at:

```text
https://your-relay.your-account.workers.dev/.well-known/openai-apps-challenge
```

The endpoint must return only the single challenge token, not JSON. Do not invent or pre-populate the token before the portal generates it.

## Manual submission prerequisites

Before pressing Submit for review:

- complete individual or business identity verification in the OpenAI Platform Dashboard for the publishing name;
- make sure the submitting account has Apps Management / `api.apps.write` permission;
- use a project with global data residency for the MCP submission;
- provide the public website, support, privacy-policy and terms URLs;
- provide an original logo that the developer has rights to use;
- keep the production reviewer credential available for the portal without exposing it in source or issues;
- in the plugin submission portal, choose **With MCP** and **Universal**, enter the production MCP URL and OAuth/reviewer details, then select **Scan Tools**;
- inspect the imported 17 tools, OAuth security schemes, annotations and server instructions before submission;
- enter the five positive and three negative test cases above with clear expected responses;
- choose only the countries/localizations where the plugin is intended to be publicly available;
- add the release notes;
- complete the domain-verification challenge once the portal gives the exact token.

Do not submit until the reviewer account is confirmed usable without MFA, email/SMS verification, VPN, local network access, the user's laptop or UCL credentials.
