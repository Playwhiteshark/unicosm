/**
 * `unicosm setup --check <Moodle address, university website or email domain>`: what Unicosm can
 * do at a university, worked out from public pages, before anything is saved.
 *
 * Each system gets one of four answers:
 *   works        Unicosm supports it as found; the value can go straight into a profile
 *   find         Unicosm supports this kind of system, but its address couldn't be worked out from
 *                public pages: find it by hand (add-a-university guide) or ask the student
 *   new-code     the university uses a system Unicosm doesn't read yet (with a rough difficulty)
 *   not-possible known not to work here (for example the Moodle app is switched off)
 *
 * Every probe is one plain request with Unicosm's own User-Agent and a short timeout. Nothing is
 * signed in to and nothing is stored. With `--courses`, and a Moodle sign-in for the same site, it
 * also reads the student's course outlines (metadata only) to see which recording system they use.
 */
import { checkMoodleSite, type MoodleSiteCheck } from "../auth/moodle-public-config.js";
import { MoodleWsClient, WS_USER_AGENT } from "../moodle/ws-client.js";

export type CheckStatus = "works" | "find" | "new-code" | "not-possible";

export interface CheckItem {
  system: string;
  status: CheckStatus;
  detail: string;
  /** A value Unicosm can use, found and checked. */
  value?: string;
  difficulty?: "small" | "medium" | "large";
}

export interface UniversityCheck {
  input: string;
  learningPlatform: CheckItem & { moodleLogin?: string };
  recordings: CheckItem;
  readingLists: CheckItem;
  library: CheckItem;
  studySpaces: CheckItem;
  timetable: CheckItem;
  courses?: { checked: number; recordingSystems: Record<string, number> } | { error: string };
  profileDraft?: Record<string, unknown>;
  notes: string[];
}

type Fetch = typeof fetch;

interface Page {
  status: number;
  url: string;
  text: string;
  headers: Headers;
}

async function get(url: string, fetchImpl: Fetch): Promise<Page | undefined> {
  try {
    const response = await fetchImpl(url, { headers: { "User-Agent": WS_USER_AGENT, Accept: "text/html,*/*;q=0.5" }, redirect: "follow", signal: AbortSignal.timeout(15_000) });
    const text = (await response.text()).slice(0, 200_000);
    return { status: response.status, url: response.url || url, text, headers: response.headers };
  } catch {
    return undefined;
  }
}

/** The university's short code, as Talis, LibCal and Panopto tenants usually spell it: the label before ac.uk, edu, etc. */
export function universityCode(host: string): string | undefined {
  const labels = host.toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (labels.length < 2) return undefined;
  const secondLevel = new Set(["ac", "edu", "co", "com", "org", "gov", "net", "uni"]);
  let index = labels.length - 2;
  if (secondLevel.has(labels[index]!) && labels.length >= 3) index -= 1;
  const code = labels[index];
  return code && /^[a-z0-9-]{2,40}$/.test(code) ? code : undefined;
}

/** Turn what the student or assistant gave (an address, a host, an email or a domain) into an https origin. */
export function normaliseInput(input: string): URL {
  const trimmed = input.trim().replace(/^.*@/, "");
  const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Give a web address or a domain.");
  return new URL(`https://${url.host}${url.pathname.replace(/\/(login\/index\.php|my\/?|course\/.*|index\.php)$/i, "").replace(/\/+$/, "")}`);
}

/** Which learning platform a page belongs to, from its address, headers and markup. */
export function fingerprintPlatform(page: Pick<Page, "url" | "text" | "headers">): "moodle" | "canvas" | "brightspace" | "blackboard" | "sakai" | undefined {
  const html = page.text;
  const url = page.url.toLowerCase();
  if (/M\.cfg\s*=|\/theme\/[a-z0-9_]+\/|moodle/i.test(html) && /M\.cfg|\/lib\/javascript\.php|\/theme\//.test(html)) return "moodle";
  if (page.headers.get("x-canvas-meta") || /\/login\/canvas|canvas-lms|instructure/i.test(html + url)) return "canvas";
  if (/\/d2l\/|brightspace|desire2learn/i.test(html + url)) return "brightspace";
  if (/\/webapps\/login|\/ultra\/|blackboard learn|bbcswebdav/i.test(html + url)) return "blackboard";
  if (/sakai/i.test(html) && /\/portal/.test(url + html)) return "sakai";
  return undefined;
}

const PLATFORM_NEW_CODE: Record<string, CheckItem> = {
  canvas: { system: "Canvas", status: "new-code", difficulty: "medium", detail: "Canvas has an official student API (personal access tokens, where the university allows them). Not built yet: see the repository's Canvas issue." },
  brightspace: { system: "Brightspace (D2L)", status: "new-code", difficulty: "large", detail: "Brightspace's API needs an app registered by the university, so a student-only route means reading pages after a browser sign-in. Not built yet." },
  blackboard: { system: "Blackboard Learn", status: "new-code", difficulty: "large", detail: "Blackboard's REST API needs an app registered by the university; a student-only route means reading pages after a browser sign-in. Not built yet." },
  sakai: { system: "Sakai", status: "new-code", difficulty: "medium", detail: "Sakai has a student-usable direct API after a browser sign-in. Not built yet." },
};

function moodleItem(site: string, check: MoodleSiteCheck): CheckItem & { moodleLogin?: string } {
  if (check.status === "app-allowed") {
    const typeOfLogin = check.config.typeoflogin;
    const moodleLogin = typeOfLogin === 1 ? "Moodle's own username/password form (the Worker's setup page can use it too)"
      : typeOfLogin === 2 ? "the university's sign-in page in a browser"
      : typeOfLogin === 3 ? "the university's sign-in page in an embedded browser"
      : "unknown";
    return { system: "Moodle", status: "works", value: (check.config.wwwroot ?? site).replace(/\/+$/, ""), detail: `${check.config.sitename ?? "Moodle"} allows the Moodle app.`, moodleLogin };
  }
  if (check.status === "bot-check") {
    return { system: "Moodle", status: "works", value: site, detail: "The site answered with a bot check, so the Moodle app setting couldn't be read from here. The sign-in runs in a real browser, which passes it: try `signin moodle`." };
  }
  return { system: "Moodle", status: "not-possible", value: site, detail: `This looks like Moodle, but the Moodle app isn't allowed (${check.detail}). Unicosm reads Moodle through the app's web service; without it, it can't. The university can switch it on (Site administration, Mobile app).` };
}

/** The university's own domain from a website, a Moodle host or a student email domain. */
export function baseHost(host: string): string {
  return host.toLowerCase().replace(/^(www|students?|live|mail|my|alumni|moodle|vle|learn|elearning|lms|canvas|brightspace|blackboard)\./, "");
}

const looksLikeMoodleHost = (site: string) => /(^|[./])(moodle|vle)[.-]/i.test(new URL(site).host);

async function platformAt(site: string, fetchImpl: Fetch, trustBotCheck: boolean, nameHint?: string): Promise<(CheckItem & { moodleLogin?: string }) | "bot-check" | undefined> {
  const check = await checkMoodleSite(site, fetchImpl);
  if (check.status === "app-allowed") return moodleItem(site, check);
  if (check.status === "bot-check") return trustBotCheck ? moodleItem(site, check) : "bot-check";
  const page = await get(site, fetchImpl);
  const platform = page && page.status < 500 ? fingerprintPlatform(page) : undefined;
  if (platform === "moodle") return moodleItem(site, check);
  if (platform) return { ...PLATFORM_NEW_CODE[platform]!, value: site };
  // Many platforms go straight to the university's sign-in page, so there's nothing to recognise:
  // a host named after a platform that answers is taken as that platform, and said to be a guess.
  if (page && page.status < 500 && nameHint && PLATFORM_NEW_CODE[nameHint]) {
    const item = PLATFORM_NEW_CODE[nameHint]!;
    return { ...item, value: site, detail: `Guessed from the address: ${site} answers and goes straight to a sign-in page. ${item.detail}` };
  }
  return undefined;
}

async function findLearningPlatform(origin: URL, fetchImpl: Fetch, notes: string[]): Promise<CheckItem & { moodleLogin?: string }> {
  const site = origin.toString().replace(/\/+$/, "");
  const challenged: string[] = [];
  // A bot check hides whether a site is Moodle at all, so it only counts where the address says Moodle.
  const direct = await platformAt(site, fetchImpl, looksLikeMoodleHost(site));
  if (direct && direct !== "bot-check") return direct;
  if (direct === "bot-check") challenged.push(site);
  // A university website or an email domain: try the usual addresses.
  const host = baseHost(origin.host);
  for (const prefix of ["moodle", "vle", "learn", "elearning", "lms", "canvas", "brightspace", "blackboard"]) {
    const candidate = `https://${prefix}.${host}`;
    if (candidate === site) continue;
    const found = await platformAt(candidate, fetchImpl, prefix === "moodle" || prefix === "vle", prefix);
    if (found === "bot-check") challenged.push(candidate);
    else if (found) {
      notes.push(`Found ${found.system} at ${candidate} by trying the usual addresses: confirm with the student that it's theirs.`);
      return found;
    }
  }
  const challengeNote = challenged.length ? ` ${challenged.join(", ")} answered with a bot check, so they couldn't be checked from here.` : "";
  return { system: "learning platform", status: "find", detail: `No Moodle (or other known platform) found from this address.${challengeNote} Ask the student for the address of the page they open for their courses.` };
}

async function findTalis(code: string | undefined, fetchImpl: Fetch): Promise<CheckItem> {
  if (code) {
    const url = `https://${code}.rl.talis.com`;
    const page = await get(url, fetchImpl);
    if (page && page.status === 200 && /talis/i.test(page.text)) return { system: "Talis Aspire", status: "works", value: url, detail: "Reading lists on Talis Aspire." };
  }
  return { system: "reading lists", status: "find", detail: "No Talis Aspire site at the usual address. Search \"reading lists\" plus the university: Talis works as is; Leganto (Ex Libris) and others would need new code (medium)." };
}

async function findPrimo(code: string | undefined, fetchImpl: Fetch): Promise<CheckItem> {
  if (code) {
    const host = `https://${code}.primo.exlibrisgroup.com`;
    const page = await get(`${host}/discovery/search`, fetchImpl);
    if (page && page.status < 500 && /primo|exlibris/i.test(page.text + page.url)) {
      return { system: "Ex Libris Primo VE", status: "find", value: host, detail: "A Primo VE catalogue answers here. The profile also needs the view ID (vid), tab and scope from the library's own search page address (add-a-university guide)." };
    }
  }
  return { system: "library catalogue", status: "find", detail: "Not found at the usual Primo address. Open the library's catalogue search: Primo VE and Archimed Syracuse work as is; others need new code (medium)." };
}

async function findLibCal(code: string | undefined, fetchImpl: Fetch): Promise<CheckItem> {
  if (code) {
    const url = `https://${code}.libcal.com`;
    const page = await get(`${url}/spaces`, fetchImpl);
    if (page && page.status === 200 && /libcal|springshare/i.test(page.text)) {
      return { system: "Springshare LibCal", status: "find", value: url, detail: "LibCal answers here. The profile also needs the bookable locations and room groups from the booking page (add-a-university guide); read the site's robots.txt and terms first." };
    }
  }
  return { system: "study spaces", status: "find", detail: "No LibCal at the usual address. If the library books rooms with LibCal (often on its own domain), it works once the profile lists the locations." };
}

async function findPanopto(code: string | undefined, fetchImpl: Fetch): Promise<CheckItem> {
  if (code) {
    for (const url of [`https://${code}.cloud.panopto.eu`, `https://${code}.hosted.panopto.com`, `https://${code}.au.panopto.com`, `https://${code}.ca.panopto.com`]) {
      const page = await get(`${url}/Panopto/Pages/Home.aspx`, fetchImpl);
      if (page && page.status < 400 && /panopto/i.test(page.text)) {
        return { system: "Panopto", status: "works", value: url, detail: "Lecture recordings on Panopto: work on a computer through Moodle; without a computer, only if the university lets students create Panopto API clients." };
      }
    }
  }
  return { system: "lecture recordings", status: "find", detail: "No Panopto site at the usual addresses. After the Moodle sign-in, `setup --check <moodle> --courses` looks inside the student's courses for the recording system." };
}

const RECORDING_SYSTEMS: Array<[string, RegExp]> = [
  ["panopto", /panopto/i],
  ["echo360", /echo360/i],
  ["kaltura", /kaltura|mediaspace/i],
  ["yuja", /yuja/i],
  ["mediasite", /mediasite|sonicfoundry/i],
  ["vimeo", /vimeo\.com/i],
  ["youtube", /youtube\.com|youtu\.be/i],
  ["teams/stream", /stream\.microsoft|microsoftstream|sharepoint\.com.*\.mp4/i],
];

interface CourseModule { modname?: string; name?: string; url?: string; description?: string; contents?: Array<{ fileurl?: string }> }

/** Count the recording systems linked from the student's courses (outlines only, nothing opened). */
export async function scanCourses(client: Pick<MoodleWsClient, "call">, limit = 8): Promise<{ checked: number; recordingSystems: Record<string, number> }> {
  const info = await client.call<{ userid: number }>("core_webservice_get_site_info");
  const courses = await client.call<Array<{ id: number }>>("core_enrol_get_users_courses", { userid: info.userid });
  const found: Record<string, number> = {};
  const picked = courses.slice(0, limit);
  for (const course of picked) {
    const sections = await client.call<Array<{ modules?: CourseModule[] }>>("core_course_get_contents", { courseid: course.id, options: [{ name: "excludecontents", value: "1" }] }).catch(() => []);
    const seen = new Set<string>();
    for (const module of sections.flatMap((section) => section.modules ?? [])) {
      const text = [module.modname, module.name, module.url, module.description].filter(Boolean).join(" ");
      for (const [name, pattern] of RECORDING_SYSTEMS) if (pattern.test(text)) seen.add(name);
    }
    for (const name of seen) found[name] = (found[name] ?? 0) + 1;
  }
  return { checked: picked.length, recordingSystems: found };
}

function recordingsFromScan(scan: { checked: number; recordingSystems: Record<string, number> }, panopto: CheckItem): CheckItem {
  const systems = Object.entries(scan.recordingSystems).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  if (systems[0] === "panopto") return { ...panopto, system: "Panopto", status: "works", detail: `Panopto appears in ${scan.recordingSystems.panopto} of ${scan.checked} courses. ${panopto.status === "works" ? panopto.detail : "Works on a computer through Moodle."}` };
  if (systems[0] && ["echo360", "kaltura", "yuja", "mediasite"].includes(systems[0])) {
    return { system: systems[0], status: "new-code", difficulty: "medium", detail: `The courses link to ${systems[0]} (${scan.recordingSystems[systems[0]]} of ${scan.checked}). Unicosm reads Panopto only; ${systems[0]} would need a new recordings adapter.` };
  }
  if (systems[0]) return { system: systems[0], status: "not-possible", detail: `Recordings seem to be on ${systems[0]}, which has no transcript route Unicosm can use. Course files and pages still work.` };
  return { system: "lecture recordings", status: "find", detail: `No recording system linked from ${scan.checked} courses. Ask the student where recorded lectures are.` };
}

export async function checkUniversity(input: string, options: { fetchImpl?: Fetch; moodleToken?: { siteUrl: string; token: string }; courses?: boolean } = {}): Promise<UniversityCheck> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const origin = normaliseInput(input);
  const notes: string[] = [];
  const learningPlatform = await findLearningPlatform(origin, fetchImpl, notes);
  const code = universityCode(baseHost(new URL(learningPlatform.value ?? origin.toString()).host)) ?? universityCode(baseHost(origin.host));
  const [readingLists, library, studySpaces, panopto] = await Promise.all([
    findTalis(code, fetchImpl),
    findPrimo(code, fetchImpl),
    findLibCal(code, fetchImpl),
    findPanopto(code, fetchImpl),
  ]);
  let recordings = panopto;
  let courses: UniversityCheck["courses"];
  if (options.courses) {
    const site = learningPlatform.value;
    if (!options.moodleToken || !site || options.moodleToken.siteUrl.replace(/\/+$/, "") !== site) {
      courses = { error: "Needs the Moodle sign-in for this site first (signin moodle), then run the check again with --courses." };
    } else {
      try {
        const scan = await scanCourses(new MoodleWsClient(options.moodleToken));
        courses = scan;
        recordings = recordingsFromScan(scan, panopto);
      } catch (error) {
        courses = { error: error instanceof Error ? error.message : String(error) };
      }
    }
  }
  const timetable: CheckItem = { system: "timetable", status: "works", detail: "Any timetable or calendar with an iCal/ICS/webcal link works, plus Moodle deadlines with no link. Find where the university's timetable offers \"Subscribe\", \"Sync\" or \"Export\" for the profile's help text." };
  if (code) notes.push(`Reading lists, the library, study spaces and Panopto were looked for at their usual addresses for "${code}". Not found there doesn't mean the university doesn't have them.`);

  let profileDraft: Record<string, unknown> | undefined;
  if (learningPlatform.system === "Moodle" && learningPlatform.status === "works" && learningPlatform.value) {
    const modules = ["timetable"];
    if (recordings.status === "works" || recordings.status === "find") modules.unshift("recordings");
    if (readingLists.status === "works") modules.push("readinglists");
    profileDraft = {
      name: "<university name>",
      moodleUrl: learningPlatform.value,
      timeZone: "<IANA time zone, e.g. Europe/London>",
      modules,
      ...(readingLists.status === "works" ? { readingListsUrl: readingLists.value } : {}),
      ...(recordings.system === "Panopto" && recordings.value ? { panoptoUrl: recordings.value } : {}),
    };
  }
  return { input, learningPlatform, recordings, readingLists, library, studySpaces, timetable, ...(courses ? { courses } : {}), ...(profileDraft ? { profileDraft } : {}), notes };
}
