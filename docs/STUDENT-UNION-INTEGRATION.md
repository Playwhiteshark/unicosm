# Students' Union UCL account integration

## Goal

The Union provider is a very small authenticated Students' Union UCL reader so the connector can answer questions about the student's **actual Union account state** instead of inferring bookings, memberships or other personal state from public pages that may be stale or incomplete.

The integration is read-only. It is available in the UCL profile only.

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

No documented public API for the student's private Union account exists, so the provider treats the authenticated, server-rendered My account surface as authoritative for the user's own state.

## Account surface

After interactive UCL sign-in, a sanitized probe of the account route (`/user/:id`) showed these tabs (a given student may see fewer):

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

The sanitized probe deliberately omits the numeric user ID, account contents, memberships, tickets, orders, names, usernames, UPI values, cookies and browser state.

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

The verifiers (`npm run verify:union-account` for the saved session, `verify:union-mcp` for the local stdio MCP path) read all eight allowed sections and print only redacted paths and length metadata, never private section content.

## Smallest architecture

Reuse the successful Moodle pattern without coupling the two sessions:

```text
one-time headed browser login
  -> UCL SSO handled interactively by the user
  -> save only studentsunionucl.org cookies/storage under the settings folder
  -> normal connector calls restore that Union-only session
  -> read My account through a headless browser
```

The Union gets its own dedicated browser profile. Moodle and Union cookies are not mixed.

On a Cloudflare-only Worker there is no browser: the student signs in on Microsoft in their own browser, pastes the union's return address into the Worker's `/setup` page, and the Worker then reads the same account sections over plain HTTPS with the union's session cookies. See [`AUTH.md`](./AUTH.md#sign-in-on-a-cloudflare-only-worker).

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
unicosm signin union       # developers: npm run auth:union-browser
```

The reusable-session reachability verifier (developers) is:

```powershell
npm run verify:union-account
```

The end-to-end local MCP verifier (developers) is:

```powershell
npm run verify:union-mcp
```

Both local verifiers deliberately print only redacted paths, content lengths and truncation state; they do not print the private account contents.

The authentication probe writes a sanitized shape report to:

```text
<settings folder>/union-browser-report.json
```

The report contains no names, usernames, UPI values, ticket/order data, memberships or cookies.

## Production boundary

The public relay surface is deliberately narrower than the local provider. It exposes only these Union tools:

```text
union_status
union_account_section
```

The broader `union_account_overview` tool is blocked by the production tool policy, and the Cloudflare-only Worker doesn't implement it either; it is available only to assistants on the computer running Unicosm.

The relay's real-user verifier (`npm run verify:relay-oauth`) exercises `union_status` plus all eight allowed `union_account_section` values end to end and rechecks Union authentication after OAuth refresh, printing only counts (for example `unionSections: 8`, `privateUnionContentPrinted: false`).
