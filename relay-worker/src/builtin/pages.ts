import { ACCESS_COOKIE, COOKIE_TTL_MS, LINK_TTL_MS, mintAccess, sameSecret, verifyAccess } from "./links.js";
import { versionStatus } from "../../../src/updates.js";
import { UNICOSM_VERSION } from "./version.js";
import { escapeHtml as h } from "./html.js";
import { launchUrl, moodlePublicConfig, normaliseMoodleAddress, tokenFromLink, tokenFromPassword, verifyMoodleToken } from "./moodle.js";
import { BUNDLED_PROFILES, moduleOn, resolveProfile, type WorkerProfile } from "./profiles.js";
import { defaultFeedName, fetchFeed, MAX_FEEDS, normalizeFeedUrl, redactFeedUrl } from "../../../src/timetable/service.js";
import { finishPanoptoSignin, panoptoCallbackPath, startPanoptoSignin } from "./panopto.js";
import { finishUnionSignin, startUnionSignin } from "./union.js";
import { readVault, vaultFor, type VaultState } from "./vault.js";

type SetupEnv = Env & { PAIRING_SECRET: string; UNICOSM_UPDATE_CHECK?: string; UNICOSM_PROFILE?: string; UNICOSM_PROFILE_JSON?: string; MOODLE_URL?: string; TIME_ZONE?: string };

const STYLE = `body{font:16px/1.5 system-ui,-apple-system,sans-serif;margin:0;background:#f6f6f4;color:#1c1c1a}main{max-width:560px;margin:0 auto;padding:20px 16px 48px}
h1{font-size:22px;margin:8px 0 16px}h2{font-size:17px;margin:24px 0 8px}section{background:#fff;border:1px solid #e2e2de;border-radius:10px;padding:14px 16px;margin:12px 0}
a.button,button{display:block;box-sizing:border-box;width:100%;padding:13px;margin:10px 0;border:0;border-radius:8px;background:#1f4fd1;color:#fff;font:600 16px system-ui;text-align:center;text-decoration:none;cursor:pointer}
button.quiet,a.quiet{background:#ecebe7;color:#1c1c1a}input,select,textarea{box-sizing:border-box;width:100%;padding:11px;border:1px solid #c9c9c3;border-radius:8px;font:16px system-ui;background:#fff}
textarea{height:88px}label{display:block;margin:10px 0 4px;font-weight:600}.note{color:#55554f;font-size:14px}.ok{color:#17663a;font-weight:600}.bad{color:#a8261b;font-weight:600}ol{padding-left:20px}li{margin:6px 0}code{background:#f0efeb;padding:1px 4px;border-radius:4px;word-break:break-all}`;

function page(title: string, body: string, extraHeaders: Record<string, string> = {}): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${h(title)} · Unicosm</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", ...extraHeaders },
  });
}

const redirect = (location: string, cookie?: string) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store", ...(cookie ? { "set-cookie": cookie } : {}) } });
const cookieValue = (request: Request) => /(?:^|;\s*)unicosm_setup=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
const accessCookie = (value: string, maxAgeMs: number) => `${ACCESS_COOKIE}=${value}; Path=/setup; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=Lax`;
const date = (iso?: string) => (iso ? new Date(iso).toUTCString().replace(/:\d\d GMT$/, " UTC") : "");

const PASTE_SCRIPT = `<script>const go=f=>f.requestSubmit?f.requestSubmit():f.submit();document.querySelectorAll("[data-paste]").forEach(b=>b.addEventListener("click",async()=>{const box=document.getElementById(b.dataset.paste);if(box.value.trim()){go(box.form);return}let denied=false;try{box.value=(await navigator.clipboard.readText()).trim()}catch(e){denied=true}if(box.value){go(box.form)}else{box.focus();alert(denied?"Your browser didn't let this page read what you copied. Press and hold the box, choose Paste, then tap Paste and finish again.":"Nothing copied yet. Copy it first (step 2), then tap Paste and finish.")}}));</script>`;

/** The sign-ins a profile has, in the order "Sign in to everything" runs them. */
type Step = "moodle" | "union" | "timetable";
const STEP_NAMES: Record<Step, string> = { moodle: "Moodle", union: "the Students' Union", timetable: "your timetable" };
function stepsFor(profile: WorkerProfile | null): Step[] {
  if (!profile) return [];
  return [
    ...(profile.moodleUrl ? (["moodle"] as Step[]) : []),
    ...(moduleOn(profile, "union") ? (["union"] as Step[]) : []),
    ...(moduleOn(profile, "timetable") ? (["timetable"] as Step[]) : []),
  ];
}
/** The step after \`current\` when running all of them, from the ?all=1 in the address. */
function nextStep(profile: WorkerProfile | null, current: Step, all: boolean): Step | undefined {
  if (!all) return undefined;
  const steps = stepsFor(profile);
  return steps[steps.indexOf(current) + 1];
}
const pasteButtons = (box: string) => `<button type="button" data-paste="${box}">Paste and finish</button><button class="quiet">Finish</button>`;
/** "Step 2 of 2" when running all sign-ins, otherwise nothing. */
function progress(profile: WorkerProfile | null, current: Step, all: boolean): string {
  const steps = stepsFor(profile);
  return all && steps.length > 1 ? `<p class="note">Step ${steps.indexOf(current) + 1} of ${steps.length}</p>` : "";
}
const doneNote = (done: string | null) => (done === "moodle" || done === "union" ? `<p class="ok">${h(STEP_NAMES[done].replace(/^the /, "The "))} connected.</p>` : "");
/** Where a step goes when it is done or skipped: the next step when running all, else a done page or the dashboard. */
const after = (profile: WorkerProfile | null, current: Step, all: boolean, done: boolean) => {
  const then = nextStep(profile, current, all);
  return then ? `/setup/${then}?all=1${done ? `&done=${current}` : ""}` : undefined;
};

export async function handleSetup(request: Request, env: SetupEnv, origin: string): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/setup" && !url.pathname.startsWith("/setup/")) return null;
  // A relay deployed without the StudentVault binding (an older config) has no setup page.
  if (!(env as Partial<SetupEnv>).STUDENT_VAULT) return null;
  if (!env.PAIRING_SECRET || env.PAIRING_SECRET.length < 8) return page("Not ready", `<h1>Not ready</h1><p>This Worker has no PAIRING_SECRET yet (or it's shorter than 8 characters). Set it in the Cloudflare dashboard under the Worker's Settings → Variables and Secrets; it's the code you'll type here. Then reload.</p>`);
  const account = env.DEV_ACCOUNT_ID;

  // A private link from the assistant: turn it into a cookie and drop it from the address bar.
  const linkKey = url.searchParams.get("k");
  if (url.pathname === "/setup" && linkKey && (await verifyAccess(env.PAIRING_SECRET, account, linkKey))) {
    return redirect("/setup", accessCookie(linkKey, LINK_TTL_MS));
  }
  if (url.pathname === "/setup/unlock" && request.method === "POST") {
    const code = String((await request.formData()).get("code") ?? "").trim();
    if (!code || !sameSecret(code, env.PAIRING_SECRET)) return unlockPage("That code doesn't match. It's the PAIRING_SECRET you set when you deployed this Worker.");
    return redirect("/setup", accessCookie(await mintAccess(env.PAIRING_SECRET, account, COOKIE_TTL_MS), COOKIE_TTL_MS));
  }
  if (!(await verifyAccess(env.PAIRING_SECRET, account, cookieValue(request)))) return unlockPage();

  const vault = vaultFor(env, account);
  const state = await readVault(vault);
  const profile = resolveProfile(env, state.site);
  const form = request.method === "POST" ? await request.formData() : undefined;
  const field = (name: string) => String(form?.get(name) ?? "").trim();

  try {
    switch (url.pathname) {
      case "/setup":
        return dashboard(state, profile, origin, env);
      case "/setup/all": {
        const first = stepsFor(profile)[0];
        return redirect(first ? `/setup/${first}?all=1` : "/setup");
      }
      case "/setup/university": {
        if (!form) return redirect("/setup");
        const profileId = field("profile");
        const timeZone = field("timeZone") || undefined;
        if (profileId && profileId !== "other" && BUNDLED_PROFILES[profileId]) {
          if (state.site?.profileId !== profileId) await vault.forgetReading();
          await vault.setValue("site", { profileId, ...(timeZone ? { timeZone } : {}) });
          return redirect("/setup");
        }
        const address = field("moodleUrl");
        if (!address) return dashboard(state, profile, origin, env, "Type your university's Moodle address (what's in the address bar when you're on Moodle).");
        const siteUrl = normaliseMoodleAddress(address);
        const config = await moodlePublicConfig(siteUrl);
        if (!config) return dashboard(state, profile, origin, env, `${siteUrl} didn't answer like a Moodle site. Check the address (open Moodle in your browser and copy the part before /login or /my).`);
        if (config.enablemobilewebservice === 0 || config.enablewebservices === 0) {
          return dashboard(state, profile, origin, env, `${h(config.sitename ?? siteUrl)} is Moodle, but it has the Moodle app switched off, so this sign-in can't work there.`);
        }
        const moodleUrl = (config.wwwroot ?? siteUrl).replace(/\/+$/, "");
        if (state.site?.moodleUrl !== moodleUrl) await vault.forgetReading();
        await vault.setValue("site", { moodleUrl, ...(timeZone ? { timeZone } : {}) });
        return redirect("/setup");
      }
      case "/setup/moodle": {
        if (!profile?.moodleUrl) return redirect("/setup");
        const all = url.searchParams.get("all") === "1";
        if (!form) return await moodleStart(vault, profile.moodleUrl, undefined, progress(profile, "moodle", all), all);
        const pending = state.pendingMoodle;
        let token: string;
        if (field("username")) {
          token = await tokenFromPassword(profile.moodleUrl, field("username"), String(form.get("password") ?? ""));
        } else if (/^[a-f0-9]{32}$/i.test(field("link"))) {
          // A bare Moodle app token (for people who already have one, e.g. from `unicosm signin moodle`).
          token = field("link");
        } else {
          if (!pending || pending.expiresAt < Date.now()) return await moodleStart(vault, profile.moodleUrl, "That sign-in timed out. Start again below.", progress(profile, "moodle", all), all);
          token = tokenFromLink(pending, field("link"));
        }
        const signin = await verifyMoodleToken(profile.moodleUrl, token);
        await vault.setValue("moodle", signin);
        await vault.setValue("pendingMoodle", null);
        const then = after(profile, "moodle", all, true);
        if (then) return redirect(then);
        return page("Moodle connected", `<h1>Moodle connected</h1><p class="ok">Signed in to ${h(signin.siteName)}.</p><p>You can close this page and go back to your assistant.</p><a class="button quiet" href="/setup">Back to setup</a>`);
      }
      case "/setup/union": {
        if (!profile || !moduleOn(profile, "union")) return redirect("/setup");
        const all = url.searchParams.get("all") === "1";
        if (!form) {
          const { pending, authorizeUrl } = await startUnionSignin(profile);
          await vault.setValue("pendingUnion", pending);
          return unionPage(authorizeUrl, profile, all, url.searchParams.get("done"), progress(profile, "union", all));
        }
        const pending = state.pendingUnion;
        if (!pending || pending.expiresAt < Date.now()) return redirect(`/setup/union${all ? "?all=1" : ""}`);
        const signin = await finishUnionSignin(pending, field("address"));
        await vault.setValue("union", signin);
        await vault.setValue("pendingUnion", null);
        const then = after(profile, "union", all, true);
        if (then) return redirect(then);
        return page("Union connected", `<h1>Students' Union connected</h1><p class="ok">Signed in.</p><p class="note">The site says this sign-in lasts until ${h(date(signin.cookieExpiresAt)) || "it ends"}. Unicosm visits it once a day to keep it in use and will ask you to sign in again when it ends.</p><a class="button quiet" href="/setup">Back to setup</a>`);
      }
      case "/setup/timetable": {
        if (!profile || !moduleOn(profile, "timetable")) return redirect("/setup");
        const all = url.searchParams.get("all") === "1";
        const feeds = state.timetable ?? [];
        if (!form) return timetablePage(profile, feeds, all, url.searchParams.get("done"), progress(profile, "timetable", all));
        if (field("remove")) {
          await vault.setValue("timetable", feeds.filter((feed) => feed.name !== field("remove")));
          await vault.setTimetableCache(null);
          return redirect("/setup/timetable");
        }
        const link = normalizeFeedUrl(field("link"));
        const body = await fetchFeed(link);
        const name = field("name") || defaultFeedName(feeds);
        const next = [...feeds.filter((feed) => feed.name !== name && feed.url !== link), { name, url: link, addedAt: new Date().toISOString() }];
        if (next.length > MAX_FEEDS) throw new Error(`At most ${MAX_FEEDS} calendars. Remove one first.`);
        await vault.setValue("timetable", next);
        await vault.setTimetableCache(null);
        const count = (body.match(/BEGIN:VEVENT/g) ?? []).length;
        return page("Timetable added", `<h1>Timetable added</h1><p class="ok">"${h(name)}" saved, with ${count} events in the calendar.</p><p>Your assistant can now answer "what's on tomorrow" or "where's my next lab". Moodle deadlines are included automatically.</p><p>You can close this page and go back to your assistant.</p><a class="button quiet" href="/setup">Back to setup</a>`);
      }
      case "/setup/recordings": {
        if (!profile?.panoptoUrl || !moduleOn(profile, "recordings")) return redirect("/setup");
        if (!form) return recordingsPage(profile, origin, state);
        const clientId = field("clientId");
        const clientSecret = field("clientSecret");
        if (!/^[0-9a-f-]{36}$/i.test(clientId) || clientSecret.length < 16) return recordingsPage(profile, origin, state, "Paste the Client ID (a long code with dashes) and the Client Secret from the API client you made in Panopto.");
        const { pending, authorizeUrl } = startPanoptoSignin(profile.panoptoUrl, origin, clientId, clientSecret);
        await vault.setValue("pendingPanopto", pending);
        return redirect(authorizeUrl);
      }
      case panoptoCallbackPath: {
        const pending = state.pendingPanopto;
        if (url.searchParams.get("error")) {
          await vault.setValue("pendingPanopto", null);
          throw new Error(`Panopto didn't finish the sign-in (${(url.searchParams.get("error") ?? "").replace(/[^\w.-]/g, "").slice(0, 40)}). Start again from Connect lecture recordings.`);
        }
        if (!pending || pending.expiresAt < Date.now() || pending.state !== url.searchParams.get("state")) {
          return page("Start again", `<h1>Start again</h1><p>That Panopto sign-in timed out or came from an older attempt.</p><a class="button" href="/setup/recordings">Connect recordings</a>`);
        }
        // One use only: clear it before the exchange, so a replayed callback finds nothing.
        await vault.setValue("pendingPanopto", null);
        const signin = await finishPanoptoSignin(pending, origin, url.searchParams.get("code") ?? "");
        await vault.setValue("panopto", signin);
        return page("Recordings connected", `<h1>Lecture recordings connected</h1><p class="ok">Panopto is connected.</p><p>Ask your assistant about a course's recordings, or what was said in a lecture. Unicosm refreshes the connection daily.</p><a class="button quiet" href="/setup">Back to setup</a>`);
      }
      case "/setup/forget": {
        const what = field("what");
        if (what === "moodle" || what === "union" || what === "site" || what === "panopto") await vault.setValue(what, null);
        if (what === "panopto") {
          await vault.setValue("panoptoFolders", null);
          await vault.setValue("pendingPanopto", null);
        }
        if (what === "all") await vault.forgetAll();
        return redirect("/setup");
      }
      default:
        return page("Not found", `<h1>Not found</h1><a class="button quiet" href="/setup">Back to setup</a>`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return page("Something went wrong", `<h1>That didn't work</h1><p class="bad">${h(message.replace(/token=[^&\s]+/gi, "token=…"))}</p><a class="button" href="${h(url.pathname + (url.searchParams.get("all") === "1" ? "?all=1" : ""))}">Try again</a><a class="button quiet" href="/setup">Back to setup</a>`);
  }
}

function unlockPage(error?: string): Response {
  return page("Unicosm setup", `<h1>Unicosm setup</h1>
<p>This page sets up your own Unicosm in your Cloudflare account. Type your pairing code to continue. It's the PAIRING_SECRET you chose when you deployed.</p>
${error ? `<p class="bad">${h(error)}</p>` : ""}
<form method="post" action="/setup/unlock"><label for="code">Pairing code</label><input id="code" name="code" type="password" autocomplete="current-password" required><button>Continue</button></form>
<p class="note">If your assistant gave you a private link, open that instead; it skips this step.</p>`);
}

async function dashboard(state: VaultState, profile: WorkerProfile | null, origin: string, env: SetupEnv, error?: string): Promise<Response> {
  const fixed = Boolean(env.UNICOSM_PROFILE_JSON?.trim() || env.UNICOSM_PROFILE?.trim());
  const options = Object.entries(BUNDLED_PROFILES).map(([id, p]) => `<option value="${h(id)}"${state.site?.profileId === id ? " selected" : ""}>${h(p.name)}</option>`).join("");
  const university = fixed
    ? `<p>${h(profile?.name ?? "")} (set in this Worker's settings).</p>`
    : `<form method="post" action="/setup/university">
<label for="profile">University</label><select id="profile" name="profile" onchange="document.getElementById('other').hidden=this.value!=='other'">${options}<option value="other"${!state.site?.profileId ? " selected" : ""}>Another university (any Moodle)</option></select>
<div id="other"${state.site?.profileId ? " hidden" : ""}><label for="moodleUrl">Moodle address</label><input id="moodleUrl" name="moodleUrl" inputmode="url" placeholder="moodle.example.ac.uk" value="${h(state.site?.moodleUrl ?? "")}"><p class="note">Some universities call Moodle something else ("intranet", "campus", "VLE"). Use the address you see when you're on it.</p></div>
<input type="hidden" name="timeZone" id="tz"><button class="quiet">Save university</button></form>
<script>document.getElementById("tz").value=Intl.DateTimeFormat().resolvedOptions().timeZone||""</script>`;

  const m = state.moodle;
  const moodle = !profile?.moodleUrl
    ? `<p class="note">Choose your university first.</p>`
    : m && !m.invalidSince && m.siteUrl === profile.moodleUrl
      ? `<p class="ok">Signed in to ${h(m.siteName)}</p><p class="note">Since ${h(date(m.obtainedAt))}. Checked daily${m.lastCheckedAt ? `, last ${h(date(m.lastCheckedAt))}` : ""}. Moodle sign-ins usually last about 12 weeks (each university can set this); Unicosm asks you to sign in again when Moodle stops accepting it.</p><a class="button quiet" href="/setup/moodle">Sign in again</a>`
      : `<p>${m?.invalidSince ? `<span class="bad">Moodle stopped accepting the sign-in on ${h(date(m.invalidSince))}.</span>` : "Not signed in."}</p><a class="button" href="/setup/moodle">Sign in to Moodle</a>`;

  const u = state.union;
  const union = !profile || !moduleOn(profile, "union")
    ? ""
    : `<h2>Students' Union</h2><section>${u && !u.invalidSince
      ? `<p class="ok">Signed in</p><p class="note">Since ${h(date(u.obtainedAt))}${u.cookieExpiresAt ? `; the site ends this sign-in around ${h(date(u.cookieExpiresAt))}` : ""}. Visited daily to keep it in use.</p><a class="button quiet" href="/setup/union">Sign in again</a>`
      : `<p>${u?.invalidSince ? `<span class="bad">The union sign-in ended on ${h(date(u.invalidSince))}.</span>` : "Not signed in."}</p><a class="button" href="/setup/union">Sign in to the Students' Union</a>`}</section>`;

  const p = state.panopto;
  const recordings = !profile || !moduleOn(profile, "recordings")
    ? ""
    : !profile.panoptoUrl
      ? `<h2>Lecture recordings</h2><section><p class="note">For this university, recordings need Unicosm running on a computer (the helper).</p></section>`
      : `<h2>Lecture recordings</h2><section>${p && !p.invalidSince
        ? `<p class="ok">Connected</p><p class="note">Since ${h(date(p.obtainedAt))}. Refreshed daily${p.lastRefreshedAt ? `, last ${h(date(p.lastRefreshedAt))}` : ""}.</p><a class="button quiet" href="/setup/recordings">Connect again</a><form method="post" action="/setup/forget"><input type="hidden" name="what" value="panopto"><button class="quiet">Disconnect</button></form>`
        : `<p>${p?.invalidSince ? `<span class="bad">Panopto ended the connection on ${h(date(p.invalidSince))}.</span>` : "Not connected. Optional: a one-time step of about two minutes."}</p><a class="button${p?.invalidSince ? "" : " quiet"}" href="/setup/recordings">Connect lecture recordings</a>`}</section>`;

  const tt = state.timetable ?? [];
  const timetable = !profile || !moduleOn(profile, "timetable")
    ? ""
    : `<h2>Timetable</h2><section>${tt.length
      ? `<p class="ok">${h(tt.map((feed) => feed.name).join(", "))}</p><p class="note">Plus your Moodle deadlines.</p><a class="button quiet" href="/setup/timetable">Change calendars</a>`
      : `<p>No calendar link yet. Moodle deadlines work without one.</p><a class="button" href="/setup/timetable">Add your timetable</a>`}</section>`;

  const extras = profile
    ? ["readinglists", "library", "discovery"].filter((name) => moduleOn(profile, name)).map((name) => ({ readinglists: "reading lists", library: "library search", discovery: "research repository" })[name]).join(", ")
    : "";

  const steps = stepsFor(profile);
  const everything = steps.length > 1
    ? `<a class="button" href="/setup/all">Sign in to everything</a><p class="note">Signs in to ${h(steps.map((step) => STEP_NAMES[step]).join(", then "))}, one after the other.</p>`
    : "";

  const release = await versionStatus(UNICOSM_VERSION, "worker", { check: env.UNICOSM_UPDATE_CHECK });
  const updates = `<h2>Updates</h2><section>${release.update
    ? `<p class="bad">${release.securityUpdate ? "A security update is out: this Worker is missing a security fix, so update it today." : "A newer Unicosm is out."} This Worker runs ${h(release.version)}.</p><p>${release.securityUpdate ? "" : "Releases can include security fixes. "}If you made this Worker with the Deploy to Cloudflare button: on GitHub (the app or the website), open your copy of Unicosm, then <b>Actions</b> → <b>Update Unicosm</b> → <b>Run workflow</b>. Cloudflare redeploys it in a minute or two, and your sign-ins stay.</p><p class="note">If you set it up from a computer with <code>unicosm setup relay</code>, update Unicosm on that computer and run <code>unicosm setup relay</code> again.</p>`
    : `<p class="note">Unicosm ${h(release.version)}. Unicosm doesn't update itself; this page and your assistant tell you when a new version is out.</p>`}</section>`;

  return page("Unicosm setup", `<h1>Unicosm setup</h1>
${error ? `<p class="bad">${error}</p>` : ""}${release.update ? `<p class="bad">${release.securityUpdate ? "Security update" : "Update"} available: see Updates below.</p>` : ""}
${everything}
<h2>University</h2><section>${university}</section>
<h2>Moodle</h2><section>${moodle}</section>
${union}
${timetable}
${extras ? `<h2>Also on, no sign-in needed</h2><section><p>${h(extras)}</p></section>` : ""}
${recordings}
<h2>Connect your assistant</h2><section><p>Add a custom connector with this address:</p><p><code>${h(origin)}/mcp</code></p><p class="note">In Claude: Settings → Connectors → Add custom connector. In ChatGPT: Settings → Apps → Create. When it asks, approve with your pairing code.</p></section>
${updates}
<form method="post" action="/setup/forget"><input type="hidden" name="what" value="all"><button class="quiet" onclick="return confirm('Delete every sign-in stored in this Worker?')">Forget all sign-ins</button></form>`);
}

async function moodleStart(vault: ReturnType<typeof vaultFor>, siteUrl: string, notice?: string, step = "", all = false): Promise<Response> {
  const action = `/setup/moodle${all ? "?all=1" : ""}`;
  const config = await moodlePublicConfig(siteUrl);
  const passport = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  await vault.setValue("pendingMoodle", { siteUrl, wwwroot: (config?.wwwroot ?? siteUrl).replace(/\/+$/, ""), passport, expiresAt: Date.now() + 20 * 60_000 });
  const launch = launchUrl(config, siteUrl, passport);
  const passwordOption = config?.showloginform === 1
    ? `<h2>Or: username and password</h2><section><p class="note">If your Moodle signs in with a plain username and password (not a university or Microsoft sign-in page), you can type them here instead. They go once from your Worker to Moodle's own app sign-in and aren't stored.</p>
<form method="post" action="${action}"><label for="u">Moodle username</label><input id="u" name="username" autocomplete="username" autocapitalize="none"><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password"><button class="quiet">Sign in</button></form></section>`
    : "";
  return page("Sign in to Moodle", `${step}<h1>Sign in to Moodle</h1>
${notice ? `<p class="bad">${h(notice)}</p>` : ""}
<section><ol>
<li>Tap the button and sign in to ${h(config?.sitename ?? "Moodle")} as you normally do.<a class="button" href="${h(launch)}" target="_blank" rel="noopener">Open Moodle sign-in</a></li>
<li>Moodle then shows a page with a link to open the Moodle app. Don't tap it. <b>Phone:</b> press and hold the link, then tap <b>Copy Link</b>. <b>Computer:</b> right-click it and choose <b>Copy link address</b>.</li>
<li>Come back here and tap <b>Paste and finish</b>.</li></ol>
<form method="post" action="${action}"><label for="link">The copied link</label><textarea id="link" name="link" placeholder="moodlemobile://token=…" autocapitalize="none" spellcheck="false"></textarea>
${pasteButtons("link")}</form></section>
<p class="note">What's going on: this is Moodle's official sign-in for its mobile app. It gives a key that the app normally keeps; here your own Cloudflare Worker keeps it, so your assistant can read your courses. Your password only goes to your university. You can cancel the key any time in Moodle under Preferences → Security keys.</p>
${passwordOption}${PASTE_SCRIPT}`);
}

function unionPage(authorizeUrl: string, profile: WorkerProfile, all = false, done: string | null = null, step = ""): Response {
  return page("Sign in to the Students' Union", `${doneNote(done)}${step}<h1>Sign in to the Students' Union</h1>
<section><ol>
<li>Tap the button and sign in with your university account as usual.<a class="button" href="${h(authorizeUrl)}" target="_blank" rel="noopener">Sign in</a></li>
<li>You land on the ${h(new URL(profile.unionUrl!).host)} home page, still showing you as signed out. That's expected: the sign-in belongs to this page, not to the union site. <strong>Don't tap the site's own Log in button</strong> (that starts a different sign-in and replaces the address). Tap the address bar straight away and copy the whole address; it ends with a long <code>#code=…</code> part.</li>
<li>Come back here straight away (the code in it expires within minutes) and tap <b>Paste and finish</b>.</li></ol>
<form method="post" action="/setup/union${all ? "?all=1" : ""}"><label for="address">The copied address</label><textarea id="address" name="address" placeholder="https://${h(new URL(profile.unionUrl!).host)}/#code=…" autocapitalize="none" spellcheck="false"></textarea>
${pasteButtons("address")}</form></section>
<p class="note">What's going on: your Worker started this sign-in, so the one-time code in that address can only be used by it. It finishes the sign-in and keeps the union site's session cookie in your Cloudflare account.</p>${PASTE_SCRIPT}`);
}

function timetablePage(profile: WorkerProfile, feeds: Array<{ name: string; url: string; addedAt: string }>, all: boolean, done: string | null, step: string): Response {
  const action = `/setup/timetable${all ? "?all=1" : ""}`;
  const help = profile.timetable?.help ?? "On your university's timetable site, look for Subscribe, Sync, Export or iCal, and copy that link.";
  const skip = all ? `<a class="button quiet" href="/setup">Skip for now</a>` : "";
  const saved = feeds.length
    ? `<h2>Saved calendars</h2><section>${feeds.map((feed) => `<form method="post" action="/setup/timetable"><p><b>${h(feed.name)}</b> <span class="note">${h(redactFeedUrl(feed.url))}, added ${h(date(feed.addedAt))}</span></p><input type="hidden" name="remove" value="${h(feed.name)}"><button class="quiet">Remove</button></form>`).join("")}</section>`
    : "";
  return page("Add your timetable", `${doneNote(done)}${step}<h1>Add your timetable</h1>
<section><ol>
<li>${h(help)}${profile.timetable?.url ? `<a class="button" href="${h(profile.timetable.url)}" target="_blank" rel="noopener">Open the timetable</a>` : ""}</li>
<li>Copy the calendar link (it may start with <code>webcal://</code> or <code>https://</code>).</li>
<li>Come back here and tap <b>Paste and finish</b>.</li></ol>
<form method="post" action="${action}"><label for="link">Calendar link</label><textarea id="link" name="link" placeholder="https://… or webcal://…" autocapitalize="none" spellcheck="false"></textarea>
${feeds.length ? `<label for="name">Name (optional)</label><input id="name" name="name" placeholder="e.g. Sports club">` : ""}
${pasteButtons("link")}</form>${skip}</section>
<p class="note">Already have your timetable in Google Calendar or Outlook? Use the same link you subscribed with (your timetable site shows it again), or in Google Calendar open that calendar's settings and copy its <b>Secret address in iCal format</b>. Only add a calendar you're happy for your assistant to read. The link is a private key: it stays in your Cloudflare account, and resetting it on the timetable site cuts off access.</p>
${saved}${PASTE_SCRIPT}`);
}

function recordingsPage(profile: WorkerProfile, origin: string, state: VaultState, error?: string): Response {
  const panopto = profile.panoptoUrl!;
  const redirectUrl = `${origin}${panoptoCallbackPath}`;
  const copy = (id: string, value: string) => `<p><code id="${id}">${h(value)}</code></p><button type="button" class="quiet" onclick="var b=this;navigator.clipboard.writeText(document.getElementById('${id}').textContent).then(function(){b.textContent='Copied'})">Copy</button>`;
  return page("Connect lecture recordings", `<h1>Connect lecture recordings</h1>
${error ? `<p class="bad">${h(error)}</p>` : ""}
<p class="note">Panopto, where the recordings live, lets each user make a key for apps they use. You make one for your own Worker once; after that, Panopto sends you straight back here.</p>
<section><ol>
<li>Open Panopto and sign in the way you normally reach your recordings.<a class="button" href="${h(panopto)}/Panopto/Pages/Home.aspx" target="_blank" rel="noopener">Open Panopto</a></li>
<li>Tap your name (top right) → <b>User Settings</b> → <b>API Clients</b> → <b>Create a new API Client</b>.</li>
<li>Client name: <b>Unicosm</b>. Client type: <b>Server-side Web Application</b>.</li>
<li>CORS Origin URL:${copy("cors", origin)}</li>
<li>Redirect URL:${copy("redir", redirectUrl)}</li>
<li>Tap <b>Create API Client</b>, then copy its <b>Client ID</b> and <b>Client Secret</b> into the boxes below.</li></ol>
<form method="post" action="/setup/recordings"><label for="clientId">Client ID</label><input id="clientId" name="clientId" autocapitalize="none" spellcheck="false" value="${h(state.pendingPanopto?.clientId ?? state.panopto?.clientId ?? "")}">
<label for="clientSecret">Client Secret</label><input id="clientSecret" name="clientSecret" type="password" autocapitalize="none" spellcheck="false">
<button>Continue to Panopto</button></form></section>
<p class="note">Panopto then asks you to sign in and allow Unicosm to read your recordings, and brings you back here. The key and the sign-in stay in your Cloudflare account. To cut access, delete the API client in Panopto, or tap Disconnect under Lecture recordings on the setup page. If you don't see <b>API Clients</b> in Panopto, your university has turned it off; recordings then need Unicosm running on a computer.</p>`);
}
