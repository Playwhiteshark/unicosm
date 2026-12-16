# Troubleshooting Unicosm

Start with facts, not guesses:

```sh
npx -y unicosm-mcp status
```

(or `unicosm status` if installed globally, or `node dist/cli.js status` in a clone). It shows the settings folder and file, the way to run (local, helper, server), the Moodle site, whether there is a Moodle sign-in, which modules are on, which browser is used and found, the recordings and Union sign-ins, whether `uv` is found, and the relay settings. It never shows secrets. From inside an assistant, `connector_status` gives the same picture for the running server.

Sign-in commands open a visible browser window and wait for the student. Run them in a terminal the student can see, and never handle their password.

## The server doesn't start or the tools don't appear

- **npx can't fetch the package.** Check the network and `npm config get registry` (it should be https://registry.npmjs.org/). As a fallback, use a clone and `node <clone>/dist/cli.js serve` as the server command (see [setup.md](setup.md), step 0).
- **Node too old.** `node --version` must be 22 or newer.
- **First start is slow.** `npx` downloads the package the first time, and the assistant may give up before it finishes. Run `npx -y unicosm-mcp status` once in a terminal to fill the cache, then reconnect the server (Claude Code: `/mcp`, then reconnect; other apps: restart).
- **Server started but nothing printed.** That's correct: in `serve` mode stdout is the MCP channel. Errors go to stderr, which the assistant's MCP log shows.

## "Moodle rejected the connector's Moodle app token (expired or reset)" or "No Moodle app token configured"

1. `npx -y unicosm-mcp signin moodle` (check first with `--status`). The student signs in to Moodle normally in the window that opens.
2. Restart or reconnect the Unicosm server in the assistant. The server reads the token when it starts, so a running server keeps the old one until restarted.
3. If the token keeps being rejected, `npx -y unicosm-mcp signin moodle --forget`, then sign in again.

A token is tied to one Moodle address. If the student changed the Moodle address in setup, they need a new sign-in.

## The Moodle sign-in window never finishes after the student signs in

The university probably uses its own branded copy of the Moodle app, which changes the link Moodle ends with. Check with the public config call in [how-it-works.md](how-it-works.md#moodle), then use the paste sign-in described there (`signin moodle --paste`). If the public config shows `enablemobilewebservice` as `0`, the university has switched the app off and the Moodle module can't sign in there.

## Recordings: "browser session is not authenticated" / "not usable or has expired" / "No ... browser authentication state exists"

`npx -y unicosm-mcp signin recordings`, sign in normally, then retry. Restart the server if the retry still fails.

## Students' Union: "Students' Union UCL is not authenticated locally" or "session expired"

`npx -y unicosm-mcp signin union`, choose "Log in with UCL", finish the normal UCL sign-in, then retry. The module is built for Students' Union UCL; for another union see [how-it-works.md](how-it-works.md#students-union-account).

## A tool error contains a sign-in link

In always-on (server) setups, an error can include a private, short-lived sign-in link. Show it to the student exactly as given. They open it on any device and sign in; then retry. Links are short-lived, and the sign-in window they open closes after 10 minutes; if it has expired, retry the tool to get a new one, or run `npx -y unicosm-mcp server-link moodle` (or `union`).

## "Unknown or expired fileId"

File IDs from `moodle_resources` are short-lived. Call `moodle_resources` again and use the new ID.

## No browser found ("No browser at ...", "Brave is not installed in a known location")

Recordings and the Union need a Chromium-family browser (Edge, Chrome, Brave or Chromium). Moodle itself doesn't.

- Run `npx -y unicosm-mcp setup` again and pick a browser from the list, or accept the private Chromium download (about 150 MB, no shortcut, not made default).
- The browser choice is `UNICOSM_BROWSER` in `settings.env` (`auto`, `edge`, `chrome`, `brave`, `chromium`, or a full path to the browser program).

## Library tools missing or failing

Library search for Primo catalogues runs a pinned Python tool through `uv`; Syracuse catalogues need nothing extra (`status` shows `Library catalogue: Syracuse at <address>`). `status` shows `Library tool (uv): missing` if it isn't installed. Install uv from https://docs.astral.sh/uv/getting-started/installation/, then restart the server. The first library call can be slow while `uvx` downloads the tool. Everything else works without uv.

## A module's tools aren't there

Modules are switched on in setup (`UNICOSM_PROVIDERS` in `settings.env`: `all`, `none`, or a comma list of `recordings,union,readinglists,library,discovery`; when it isn't set, the profile's `modules` list applies). A module stays off, whatever that setting says, when the university profile has no address for it: reading lists need `readingListsUrl`, library needs `library`, Discovery needs `discoveryUrl`, the Union needs `unionUrl`. Add the address to the profile (see [add-a-university.md](add-a-university.md)), run setup again to switch the module on, then restart the server.

## "University profile ... was not found" or "University profile ...: needs a ..."

`UNICOSM_PROFILE` (in `settings.env`) names a profile that doesn't exist, or the profile file is invalid. Profiles are looked up first in `<settings folder>/profiles/<name>.json`, then in the built-in `profiles/` folder. The message names the problem (for example `"moodleUrl" must be an https:// address`). Fix the file, or run setup again and choose a university.

## Web or phone assistant: "helper not connected" or tools time out

The relay forwards calls to the computer running `unicosm helper`.

- Is the computer on and is the helper running? Start it with `npx -y unicosm-mcp helper` (or `unicosm start`) and watch for a "connected to relay" line. "relay disconnected; retrying" means it can't reach the relay; check the internet connection and the relay address.
- `status` should show `Helper settings: present`. If `missing`, run `setup relay` again from the clone.
- If setup was asked to start the helper at login: Windows uses a Task Scheduler task, macOS a LaunchAgent, Linux a systemd user service. Check that it's enabled.
- "Local connector is missing required tools" means the helper's local server doesn't offer one of the core tools (status, document cache, Moodle); usually the computer's code is older or newer than the relay. Update both and redeploy the relay with `setup relay`.
- "<tool> is not switched on for this university/profile" is expected when that module (recordings, Union, reading lists, library, Discovery) is off in this setup; the helper still runs. Switch the module on with `unicosm setup` if the university has it, then restart the helper.

## Relay pairing problems

- The pairing code is set when the relay is first deployed and saved as `UCL_RELAY_PAIRING_SECRET` in `settings.env` in the settings folder. Tell the student where it is; don't print it into chat.
- The connector address must end in `/mcp`: `https://<their-relay>/mcp`.
- `setup relay` needs the repository's `relay-worker/` folder, which isn't in the npm package. Run it from a clone.
- Wrangler sign-in problems are between the student and Cloudflare: run `npx wrangler login` in `relay-worker/` and retry.

## Still stuck

Collect the `status` output and the exact error text, with any tokens, links and personal details removed, and suggest opening an issue at https://github.com/Playwhiteshark/unicosm/issues.
