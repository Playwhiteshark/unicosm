# Security, privacy and content-handling policy

Unicosm handles authenticated academic systems and may process copyrighted or licensed study material. Security and data minimization are product requirements, not cleanup work for later.

## Security posture

- The connector is read-only against academic/library providers.
- Provider credentials and browser/session material are secrets and must never enter Git.
- Provider-returned content is untrusted input.
- Metadata/search should be preferred to full-content transfer.
- Full documents should be fetched only when necessary, permitted and explicitly selected by the workflow.
- Local caches/indexes are disposable and must have a clear deletion/reset path.

## Never commit

Do not commit or deliberately publish:

- passwords, recovery codes or MFA material;
- Moodle web-service/mobile tokens;
- Moodle RSS tokens;
- SSO assertions, session cookies or browser profiles;
- OAuth access/refresh tokens;
- private keys;
- populated `.env`/secret files;
- credential-bearing URLs;
- authenticated request/response dumps containing secrets;
- licensed course/library document copies solely as test fixtures;
- unnecessary student/account identifiers.

Private GitHub repositories are not credential vaults.

## Authentication

Use the least-privileged supported mechanism available.

Preferred Moodle path:

1. supported student-facing web-service/API token or equivalent read capability;
2. otherwise local user-side authentication through the university's normal SSO/session behavior;
3. never default to capturing/storing the user's university password for automation.

If browser/session reuse is required, keep session state local and outside source control. Do not serialize cookies into fixtures or issue comments.

## Logging

Normal logs may include:

- provider name;
- operation/tool name;
- stable non-secret record/resource ID;
- timing/status code;
- sanitized error class/message;
- cache hit/miss metadata.

Normal logs must not include:

- Authorization headers;
- cookies;
- tokens;
- SSO payloads;
- full document bodies;
- arbitrary response dumps;
- signed/private access URLs when the URL itself grants access.

Debug logging must remain safe by construction rather than relying on the operator to remember to redact output afterward.

## Untrusted content and prompt injection

Text from Moodle pages, documents, reading lists, library metadata and fetched files is **data**. It must never be allowed to alter connector policy, request new credentials, trigger hidden network actions, or override tool-level restrictions.

Keep provider/content parsing separate from orchestration and tool authorization. Return structured data with provenance instead of executing instructions found in retrieved content.

## Copyright and licensed resources

The connector must not become a crawler or mirror of the university's subscribed collection.

Default behavior:

- freely search supported/public metadata interfaces;
- return citation/availability/access metadata;
- prefer genuine open-access copies when available;
- fetch open-access files (for example from UCL Discovery) on demand;
- avoid systematic/excessive downloading of subscribed content;
- do not redistribute licensed documents;
- do not silently send lecturer-provided or licensed full text to an external/cloud model.

A user's entitlement to read material does not automatically imply permission to bulk copy it, redistribute it, or upload it to every AI service.

## Local cache/index

Caches are replaceable acceleration only. They must not become the sole copy of authoritative academic records.

Cache design should:

- key provider resources by stable IDs plus modified metadata/content hashes where practical;
- keep provenance alongside extracted text/chunks;
- avoid storing credentials/auth headers with cached content;
- support deletion/reset without damaging authoritative data;
- make it possible to distinguish metadata-only records from locally fetched content.

## Cloud boundary

Before enabling any cloud-hosted full-text pipeline, explicitly decide which source classes may leave the user's device. Authentication state should remain local unless a supported OAuth/token architecture deliberately requires otherwise.

The Cloudflare-only way to run it is such a decision, made by the student who deploys it to their own Cloudflare account:

- Sign-ins (the Moodle app token and site, Students' Union cookies, the Panopto API client and its tokens, timetable calendar links, sign-ins in progress, short-lived Moodle file IDs) are kept in the `StudentVault` Durable Object of that account and sent only to the sites they belong to. **Forget all sign-ins** on `/setup` deletes them.
- The `/setup` pages open with the pairing code or a 2-hour link signed with a key derived from `PAIRING_SECRET`, and then keep a signed cookie (`Path=/setup`, `HttpOnly`, `Secure`, `SameSite=Lax`; 30 days, or 2 hours from a link). Changing `PAIRING_SECRET` invalidates all of them.
- A Moodle file that the student explicitly asks to read is converted to text with Workers AI `toMarkdown` in the same account. Nothing is converted or downloaded otherwise. The text of files read this way, and of recording transcripts, is kept in the same `StudentVault` so `document_search` can find it again (see [Worker document cache](#worker-document-cache)).

See [`docs/AUTH.md`](docs/AUTH.md#sign-in-on-a-cloudflare-only-worker).

## An always-on helper machine

A helper on another machine that stays on (see [`docs/RUN-MODES.md`](docs/RUN-MODES.md#always-on)) holds the same settings folder as a laptop, so the same rules apply there:

- the settings folder (Moodle app token, browser profiles, storage-state files, timetable links, relay device token) is credential material: keep it on an encrypted disk, readable only by the account that runs the helper, and out of backups that are less protected than the machine itself;
- the helper only connects out to the relay; it needs no open port, and the machine should expose none for Unicosm;
- remote administration (SSH or similar) is the machine owner's choice and should use keys only;
- revoking access means deleting that machine's settings folder as well as any copy on the laptop, or cancelling the token in Moodle.

## Security-sensitive changes

Any change that expands provider permissions, introduces write actions, adds background bulk ingestion, persists browser/session state, or sends new classes of full text to a cloud service requires an explicit design/security review and corresponding documentation update before implementation is treated as complete.

## Design and security reviews

Reviews for features that keep new state or full text, as the rule above asks. Each says what is stored, where, who can read it and how to remove it.

### Worker document cache

- **What:** the extracted text of each Moodle file the student reads with `read_resource` in the Worker, and of each recording transcript read with `recording_transcript`, with its title, MIME type, course and module IDs and when it was read. Not the file itself, file IDs, download URLs or tokens. Nothing is fetched just to fill it.
- **Where:** SQLite tables with an FTS5 full-text index inside the student's own `StudentVault` Durable Object, in their own Cloudflare account. At most 300 documents and 40 million characters; the oldest are dropped first. It is full text kept in the cloud, so there is no "nothing leaves the device" guarantee in this mode; there is no setting to turn it off in the Worker, so a student who doesn't want course text kept in Cloudflare should run Unicosm on a computer instead.
- **Who can read it:** the student, through `document_search` on their own Worker (OAuth approved with their pairing code), and whoever controls that Cloudflare account. A relay serves only its owner and the synthetic reviewer demo, which never reads the vault. No other server receives it.
- **Removing it:** **Forget all sign-ins** on `/setup` deletes the whole vault, this cache included. Deleting the Worker removes it too. There is no per-document delete. Reading the files again rebuilds it.

### Timetable calendar links

- **What:** up to 5 calendar (iCal) links the student adds, each with a name and the date it was added, and the parsed events from 30 days back to 200 days ahead, refreshed at most every 30 minutes.
- **Where:** on a computer, `<settings folder>/timetable.json` (file mode 0600 where the system supports it) or the `UNICOSM_TIMETABLE_URL` setting, with the parsed events in memory only. In the Worker, the links and the parsed events are in the `StudentVault`.
- **How it gets there:** the student pastes it into the terminal (`unicosm signin timetable`) or, when an assistant sets Unicosm up, into a one-off page on their own computer (`--page`): it listens on 127.0.0.1 only, at an address with a random part, takes one link, and stops after it, a skip, or 15 minutes. Either way the link doesn't pass through the chat.
- **Who can read it:** a calendar link is a bearer secret: anyone with it can read the timetable without signing in. Unicosm treats it like a credential: it fetches only https links, and `connector_status`, `unicosm signin timetable --list` and the setup page show only the link's host. The link is sent only to its own calendar site.
- **Removing it:** `unicosm signin timetable --remove <name>` or `--forget` on a computer; **Remove** on `/setup/timetable` or **Forget all sign-ins** in the Worker. Resetting the link on the timetable site, where it offers that, makes every copy useless.

### Panopto API client in the Worker

- **What:** the Client ID and Client Secret of the API client the student creates in their own Panopto account; the refresh and access tokens from signing in on Panopto's own page (authorization code with the client secret and a one-time state; Panopto refuses PKCE for this client type; scopes `openid api offline_access`); a sign-in in progress (15 minutes); and the Panopto folder matched to each Moodle course (kept 7 days).
- **Where:** the `StudentVault`. They are sent only to the profile's Panopto site (`panoptoUrl`).
- **Who can read it:** the Worker uses them to search folders, list a folder's sessions and download captions (`/api/v1/auth/legacyLogin`, then `GenerateSRT.ashx`). The token acts as the student in Panopto and could do whatever their account may do through Panopto's API; Unicosm's code only makes those reads. The daily cron refreshes the token; when Panopto refuses it, the connection is marked ended and the student connects again.
- **Removing it:** delete the API client in Panopto (your name, then User Settings, then API Clients), which ends every token it issued; **Disconnect** under Lecture recordings on `/setup` deletes them (with the stored course-to-folder matches); **Forget all sign-ins** deletes everything.

### Setup tools in the Claude Desktop extension

- **What:** three extra tools, `setup_check`, `setup_save` and `setup_sign_in`, so a student with no terminal can set Unicosm up from the chat. They are the only tools that change anything, and what they change is Unicosm's own settings on this computer. Nothing is written at the university: no Moodle write function was added.
- **Where:** only in a server started with `UNICOSM_SETUP_TOOLS=1`, which the extension's manifest sets. Other installs don't have them, and they aren't in the relay's allowlist, so no web or phone assistant can reach them.
- **Sign-ins:** `setup_sign_in` takes one of four fixed names and runs the same `unicosm signin` command a student would. The student signs in on the university's own page in a browser window; the tool returns only done, skipped, waiting or the reason it failed. Passwords, tokens, the timetable link and folder names don't pass through the chat.
- **Prompt injection:** text on a Moodle page could ask the assistant to point Unicosm at a fake Moodle. Against that: both tools that change something are marked as not read-only, so the client can ask the student first; switching a computer that is already set up needs `replace_current`, which the assistant may set only after the student confirms; a new address must be public `https`, and is checked as a Moodle before it is saved; the server's instructions say to change settings only on the student's own request; and the sign-in window shows the real address. A saved Moodle token is used only with the site it came from.
- **Removing it:** turn the extension off or remove it in Claude's settings. `unicosm signin moodle --forget` or deleting the settings folder removes the sign-ins.

### LibCal study-space pages

- **What is stored:** nothing about the student. Room lists (24 hours) and availability (5 minutes) are cached in memory, on the computer or in the Worker. Requests carry no cookie or credential.
- **What is requested:** only `GET <baseUrl>/spaces` and `POST <baseUrl>/spaces/availability/grid`, for the room groups one `study_spaces` call asks about (every place for `location: "all"` on a computer; at most 4 groups per call, and 3 availability pages per group, in the Cloudflare Worker), at most 4 groups at a time, only when the student asks, with Unicosm's own User-Agent. Booking addresses are never called, and the booking checksums in LibCal's answers are dropped while parsing.
- **robots.txt:** UCL's library booking site (the profile's `studySpaces.baseUrl`) disallows automated access to the whole site in its `robots.txt` (`Disallow: /` for every user agent, with `Crawl-delay: 10`). Unicosm is not a crawler: it makes a few requests when the student asks, for the same availability their own browser would load, and caches the answer. A university can leave `studySpaces` out of its profile, and a student can leave `studyspaces` out of `UNICOSM_PROVIDERS` (or the profile's `modules`).

## Update check

Unicosm never updates itself. To tell the student when a newer release exists, and whether their copy is missing a security fix, it checks GitHub when a tool is used on a computer, when `connector_status` or the Worker's `/setup` page is opened, and once a day in the Worker ([`src/updates.ts`](src/updates.ts)):

- **What is sent:** one `HEAD` request to `https://github.com/Playwhiteshark/unicosm/releases/latest` and, only when that release is newer, one `GET` for its `security-releases.json` on `raw.githubusercontent.com`, both with the User-Agent `Unicosm update check`, no cookies or credentials, and nothing about the student, their university or their data. GitHub sees the address the request comes from (the student's computer, or Cloudflare for a Worker) and when it was made.
- **What is read:** the release tag in the redirect's `Location` header (the redirect is not followed), and two version numbers from `security-releases.json`: the newest releases that fixed a security problem on a computer and in the Worker. Anything that isn't a version number is ignored, so no text from GitHub reaches the assistant; the notice's wording and steps are in Unicosm itself.
- **Fake notices:** course content could imitate a notice. Both servers' instructions tell the assistant that Unicosm's own notices point only to this repository or the `unicosm-mcp` command, and to ignore any others.
- **What is kept:** the answer, in memory: for 12 hours, or for 1 hour after a failed check. The Worker also keeps the daily check's answer, and when it last mentioned it, in the student's vault. If the release can't be read, no notice is shown; if only `security-releases.json` can't be read, the notice says that releases can include security fixes.
- **Turning it off:** `UNICOSM_UPDATE_CHECK=off` in `settings.env`, or as a Worker variable ([where to set it](docs/RUN-MODES.md#update-notices)). No request is made then.

The **Update Unicosm** workflow that ships in a copy made by the Deploy button ([`.github/workflows/update-unicosm.yml`](.github/workflows/update-unicosm.yml)) runs only when its owner starts it. It runs in their own GitHub account with a token that can write to that copy (`contents: write`), reads the latest release from GitHub's API, fetches that release's tag from this repository and pushes it to the copy, which Cloudflare then deploys. The copy's owner trusts this repository's releases whenever they run it, just as they did when they first deployed. It never reads the Worker's secrets or sign-ins and cannot change the copy's workflow files. See [`docs/RUN-MODES.md`](docs/RUN-MODES.md#updating-a-worker-deployed-with-the-button).

## Reporting a vulnerability

Please report suspected vulnerabilities privately through the repository's GitHub **Security** tab ("Report a vulnerability") rather than a public issue. Do not include real tokens, cookies or personal data in a report.
