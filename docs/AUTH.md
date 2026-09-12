# Authentication decision record

## Current status

**Unresolved; first engineering spike.**

The user can authenticate to UCL Moodle in the browser. The Moodle token/security page currently exposes an **RSS token**. That token is for tokenized RSS access and is **not** evidence of a general Moodle Web Services/API credential.

Do not use, store, paste or log the real RSS token during development.

## Goal

Prove the smallest safe read-only path that can:

1. identify the authenticated Moodle user/site;
2. list enrolled courses;
3. retrieve one course's section/resource structure;
4. fetch one explicitly selected permitted resource;
5. do all of the above without leaking credential/session material into Git, normal logs, fixtures or assistant-visible output.

The result of this spike should determine the implementation framework and transport choices.

## Preferred path: supported Moodle web service/API

If UCL exposes a suitable student-facing Moodle service, prefer the official API using the minimum functions/scopes necessary.

Candidate primitive calls, subject to what UCL actually enables, include:

```text
core_webservice_get_site_info
course/enrolment listing
core_course_get_contents
permitted file/resource download endpoints
```

The implementation must discover what is truly enabled rather than assuming the generic Moodle API surface is available at UCL.

### Success criteria

- authentication uses a supported user-scoped credential or exchange;
- only read functions needed by the connector are enabled/used;
- course/resource calls work against the user's real account;
- file fetch is possible for a selected entitled resource;
- credential material can be supplied through a local secret mechanism rather than source/config committed to Git;
- logs are safe by default.

## Fallback path: local authenticated session transport

If UCL does not expose an appropriate Moodle web-service credential, use a **user-side local authentication/read layer**.

Principles:

- sign in through normal UCL/Moodle SSO;
- keep browser/session state local;
- do not store the user's UCL password for automation;
- avoid brittle form/password replay;
- fetch only resources the user is entitled to access;
- prefer explicit/on-demand fetch to whole-site mirroring;
- preserve Moodle stable IDs/URLs/modified metadata so locally processed content stays traceable to Moodle;
- keep the session/auth mechanism replaceable behind an authenticated transport boundary.

A browser-assisted login flow or reuse of a securely stored local session may be acceptable if it can be implemented robustly without exporting cookies into project files.

## Rejected/default-forbidden approaches

Do not make any of these the default architecture:

- treating the RSS token as a Moodle API token;
- asking the user to paste their UCL password into a config file;
- storing UCL credentials in GitHub Actions/repo files merely to make testing convenient;
- committing browser cookies/session dumps;
- automated password replay against SSO when a normal browser/session flow is available;
- remote hosted credential capture solely to avoid a local auth step;
- silently downloading all enrolled-course content during authentication setup.

## Spike procedure

The first issue should work through this sequence:

### A. Capability discovery

- inspect the authenticated Moodle UI/account for supported service/token options;
- record only the **type/name/capability**, never the secret value;
- inspect normal browser network behavior only as needed to understand supported requests, avoiding saved dumps with cookies/tokens.

### B. Official API probe, if a suitable service exists

- call the smallest site-info endpoint;
- list enrolled courses;
- retrieve one course outline/content structure;
- fetch one selected resource;
- inspect logs/output for secret leakage.

### C. Local-session probe, if no suitable API service exists

- prove interactive SSO/session acquisition locally;
- issue one authenticated read request;
- list course/resource metadata;
- fetch one selected file;
- prove persisted session material can stay outside Git and be revoked/cleared.

### D. Decision

Update this document with:

- chosen auth/transport path;
- evidence that it works;
- credential/session storage location/class (not the secret itself);
- required permissions/functions;
- refresh/expiry behavior;
- logout/revocation/reset behavior;
- framework/runtime implications;
- known limitations.

Then close the spike issue only after the current-truth docs reflect the result.

## Other providers

Talis/ReadingLists, Primo/Explore metadata and UCL Discovery are expected to offer easier public/read-only paths. Their implementation should still avoid copying authentication assumptions from Moodle. Each adapter owns its own transport/auth requirements.
