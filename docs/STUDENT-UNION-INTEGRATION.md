# Students' Union UCL account integration

## Goal

Add a very small authenticated Students' Union UCL provider so the connector can answer questions about the student's **actual Union account state** instead of inferring bookings, memberships or other personal state from public pages that may be stale or incomplete.

The integration is read-only.

## Research findings

Official Students' Union UCL guidance confirms:

- current UCL students use **Log in with UCL** on `studentsunionucl.org`; there is no separate Union password for UCL accounts;
- the student's private **My account** page is where the Union exposes account data;
- upcoming event tickets appear on My account and a dedicated Tickets tab;
- Orders are available from My account;
- club/society pages can be reached from My account and authenticated membership state is used by the site;
- Elections and other account-specific areas are exposed as authenticated My account tabs when applicable;
- the Union's website/membership-management system is Drupal.

Useful official pages:

- https://studentsunionucl.org/how-to/website/reset-my-password
- https://studentsunionucl.org/node/135354
- https://studentsunionucl.org/how-to/website/tickets-for-events
- https://studentsunionucl.org/how-to/clubs-and-societies/managing-your-membership
- https://studentsunionucl.org/data-protection-and-privacy-policy

No documented public API for the student's private Union account was found. V1 therefore treats the authenticated, server-rendered My account surface as authoritative for the user's own state.

## Real-account surface acceptance

Interactive UCL sign-in succeeded on 16 September 2026 and the sanitized account-surface probe confirmed a private account route under `/user/:id` with these live tabs:

```text
Profile
Memberships
Bookings
Edit
Submissions
Tickets
Orders
Courses & training
Posted ads
Bank details
Contact preferences
Self-definition
Elections
CRIS registration
artsConnect
Challenge Logs
Saved
Log hours
```

The sanitized probe deliberately omitted the numeric user ID, account contents, memberships, tickets, orders, names, usernames, UPI values, cookies and browser state.

For assistant access we intentionally expose only the study/activity-relevant read-only sections:

```text
memberships
bookings
tickets
orders
courses
submissions
elections
saved
```

Profile editing, bank details, contact preferences, self-definition and other higher-sensitivity/account-management sections are not exposed through the connector.

The reusable-session verifier passed on 16 September 2026. All eight allowed sections were reachable through the saved Union-only browser state, returned bounded text, and reported only redacted paths/length metadata. The verifier printed no private section content.

The end-to-end local MCP verifier also passed on 16 September 2026. `union_status` confirmed the saved session and `union_account_section` successfully read all eight allowed sections through the actual local stdio MCP server, again printing only redacted paths and content lengths.

The public OAuth relay verifier then passed the full real-user Union path on 16 September 2026. Through the live production MCP endpoint it called `union_status` plus all eight allowed `union_account_section` values via Worker -> Durable Object -> companion WebSocket -> local stdio MCP -> Students' Union UCL, then rechecked Union authentication after OAuth refresh. The verifier reported `providerReadsPerformed.union: true`, `unionSections: 8`, and `privateUnionContentPrinted: false`.

## Smallest architecture

Reuse the successful Moodle pattern without coupling the two sessions:

```text
one-time headed Edge login
  -> UCL SSO handled interactively by the user
  -> save only studentsunionucl.org cookies/storage under .local/
  -> normal connector calls restore that Union-only session
  -> read My account through a headless browser
```

The Union gets its own dedicated browser profile. Moodle and Union cookies are not mixed.

The connector never asks for or stores the UCL password. Identity-provider DOM/state is not copied into the reusable session file.

## Local tools

The local MCP server exposes:

```text
union_status
union_account_overview
union_account_section
```

`union_account_overview` follows the authenticated site's own **My account** link and returns bounded text from that private page plus redacted account navigation. It remains local-only because it is broader than needed for ChatGPT.

`union_account_section` accepts one of the allowed section names above. It resolves the section from the live authenticated account navigation rather than constructing a user-specific URL, then returns bounded private page text. For the student's own memberships, bookings, tickets, orders, course/training history, submissions, elections and saved items, this authenticated account data should take precedence over public listings.

The authentication command is:

```powershell
npm run auth:union-browser
```

The reusable-session reachability verifier is:

```powershell
npm run verify:union-account
```

The end-to-end local MCP verifier is:

```powershell
npm run verify:union-mcp
```

Both local verifiers deliberately print only redacted paths, content lengths and truncation state; they do not print the private account contents.

The authentication probe writes a sanitized shape report to:

```text
.local/union-browser-report.json
```

The report contains no names, usernames, UPI values, ticket/order data, memberships or cookies.

## Production boundary

The public ChatGPT surface is deliberately narrower than the local provider. The production 17-tool relay exposes only these Union tools:

```text
union_status
union_account_section
```

The broader `union_account_overview` tool is blocked by the production tool policy.

Production gates:

1. real Union login succeeds — **passed**;
2. sanitized private-account surface discovery — **passed**;
3. all eight allowed sections are reachable through the reusable Union-only session — **passed**;
4. local MCP tool path — **passed**;
5. production allowlist + relay schema + reviewer fixtures + privacy/submission docs — **implemented and merged**;
6. updated Worker reviewer acceptance — **passed**;
7. real-user public OAuth relay reads for `union_status` + all eight allowed account sections — **passed**.

The Students' Union integration is therefore production-accepted at the connector/relay layer. Remaining work is plugin publication and ordinary-Chat acceptance, not Union backend engineering.
