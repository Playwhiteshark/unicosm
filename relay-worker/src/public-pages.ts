const HTML_HEADERS = {
  "Cache-Control": "public, max-age=300",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Type": "text/html; charset=utf-8",
} as const;

const TEXT_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Type": "text/plain; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
} as const;

export type PublicPageEnv = {
  OPENAI_APPS_CHALLENGE?: string;
  /** Who to contact about this relay: an email address or an https:// page. Set per relay. */
  SUPPORT_CONTACT?: string;
};

/** The relay owner's contact as HTML, from SUPPORT_CONTACT. */
export function supportContactHtml(env: PublicPageEnv): string {
  const contact = env.SUPPORT_CONTACT?.trim();
  if (!contact) return "the person who runs this relay";
  if (/^https:\/\//i.test(contact)) return `<a href="${escapeHtml(contact)}">${escapeHtml(contact)}</a>`;
  if (/^[^\s@<>"]+@[^\s@<>"]+$/.test(contact)) return `<a href="mailto:${escapeHtml(contact)}">${escapeHtml(contact)}</a>`;
  return escapeHtml(contact);
}

export function publicPageResponse(pathname: string, env: PublicPageEnv): Response | null {
  switch (pathname) {
    case "/":
      return htmlPage(
        "Unicosm",
        `
<h1>Unicosm</h1>
<p>An independent, read-only connector that lets a signed-in user work with UCL study resources from ChatGPT.</p>
<p>The connector supports Moodle course information, selected private Students' Union UCL account sections, ReadingLists@UCL, UCL Library discovery, UCL Discovery, and a local cache of documents the user has explicitly read.</p>
<p>Private Moodle and Students' Union browser state and the local document cache stay on the user's own computer. The public relay handles OAuth and request transport and does not store UCL credentials or provider browser sessions.</p>
<nav>
  <a href="/privacy">Privacy</a> ·
  <a href="/terms">Terms</a> ·
  <a href="/support">Support</a>
</nav>
<p><small>Independent project. Not an official University College London or Students' Union UCL product and not affiliated with or endorsed by UCL, Students' Union UCL, or OpenAI.</small></p>`,
      );
    case "/privacy":
      return htmlPage(
        "Privacy — Unicosm",
        `
<h1>Privacy Policy</h1>
<p><strong>Effective date:</strong> 16 September 2026</p>
<p>Unicosm is an independent read-only connector. This policy describes the data handled by the public relay and paired local companion.</p>

<h2>Data handled by the public relay</h2>
<ul>
  <li>OAuth client, authorization, access, and refresh-token state needed to authenticate the plugin.</li>
  <li>A relay account identifier used to route a request to the correct paired device or to the isolated reviewer demo.</li>
  <li>Tool arguments and tool results while a request is being fulfilled.</li>
  <li>Operational request metadata produced by the hosting platform, such as request timing and service diagnostics.</li>
</ul>

<h2>Data that remains local</h2>
<p>UCL credentials, Moodle cookies, Students' Union UCL cookies, browser profiles, authenticated provider-session state, and the extracted-document cache remain on the user's paired computer. They are not intentionally uploaded to or stored by the public relay.</p>

<h2>Study and account data</h2>
<p>When the user asks ChatGPT to read or search study resources or their own selected Students' Union UCL account sections, relevant course, document, membership, booking, ticket, order, course/training, submission, election, saved-item, reading-list, library, or Discovery content may transit the relay as necessary to return the requested result. The relay does not intentionally persist tool arguments or returned provider content after request handling.</p>
<p>The published Union tools do not expose profile editing, bank details, contact preferences, self-definition, or other account-management sections.</p>

<h2>Reviewer demo</h2>
<p>The plugin-review account uses deterministic synthetic fixtures. It does not contact UCL or Students' Union UCL systems and does not contain real student data.</p>

<h2>Third-party services</h2>
<p>The relay is hosted on Cloudflare infrastructure and is accessed by OpenAI products when the user invokes the plugin. UCL and Students' Union UCL provider services remain subject to their own policies. The connector is not operated by UCL, Students' Union UCL, or OpenAI.</p>

<h2>Security and access</h2>
<p>The public MCP surface is read-only and exposes no generic filesystem, shell, browser-control, profile-editing, payment, or bank-detail capability. Device authentication is separate from plugin OAuth authentication.</p>

<h2>Retention</h2>
<p>OAuth provider state is retained as needed to keep authorized connections working. The relay does not intentionally store returned study/account content or tool arguments. Local extracted documents and provider browser sessions remain under the user's control on the paired computer.</p>

<h2>Contact and policy updates</h2>
<p>For privacy or support questions, contact ${supportContactHtml(env)} or use the <a href="/support">support page</a>. This policy may be updated if the implementation or data handling changes.</p>`,
      );
    case "/terms":
      return htmlPage(
        "Terms — Unicosm",
        `
<h1>Terms of Use</h1>
<p><strong>Effective date:</strong> 16 September 2026</p>
<p>Unicosm is an independent software project that provides read-only access to study resources and selected authenticated Students' Union UCL account sections through supported provider interfaces and a paired local companion.</p>

<h2>Independent service</h2>
<p>This project is not an official University College London or Students' Union UCL product and is not affiliated with, sponsored by, or endorsed by UCL, Students' Union UCL, or OpenAI. UCL, Moodle, ReadingLists@UCL, UCL Library, UCL Discovery, Students' Union UCL, ChatGPT, and OpenAI remain the property and services of their respective owners.</p>

<h2>Permitted use</h2>
<p>Users must access only accounts and resources they are authorized to use and must comply with applicable university, union, provider, platform, copyright, and academic-integrity rules.</p>

<h2>Read-only scope</h2>
<p>The published plugin is read-only with respect to provider systems. It does not submit coursework, modify Moodle data, buy tickets or memberships, alter Students' Union account data, submit forms, vote in elections, send messages, alter library records, or perform other write actions on provider systems. Reading a selected Moodle resource may store extracted text in the disposable local cache on the user's paired computer.</p>

<h2>Accuracy</h2>
<p>Tool results, extracted text, search results, account-page text, and generated citations may be incomplete or contain errors. Users should verify important academic, booking, membership, election, or citation information against the authoritative provider before relying on it.</p>

<h2>Availability</h2>
<p>The service depends on third-party systems, network access, the user's paired computer for private provider access, and valid provider sessions. Availability is not guaranteed.</p>

<h2>Changes</h2>
<p>These terms may be updated as the plugin, provider integrations, or publication requirements change. Continued use after an update constitutes acceptance of the revised terms.</p>`,
      );
    case "/support":
      return htmlPage(
        "Support — Unicosm",
        `
<h1>Support</h1>
<p>Unicosm is an independent project.</p>
<p>For connection problems, first check that the local companion is running and that the relevant Moodle or Students' Union UCL browser session is still authenticated. If the plugin reports that the paired device is offline, restart the companion before retrying.</p>
<p>For support, plugin-review, privacy, or publication questions, contact ${supportContactHtml(env)}.</p>
<p>This page is intentionally public so the submission listing has a stable support URL. It does not expose private repository access or UCL credentials.</p>`,
      );
    case "/.well-known/openai-apps-challenge": {
      const token = env.OPENAI_APPS_CHALLENGE?.trim();
      if (!token) return new Response("Not configured", { status: 404, headers: TEXT_HEADERS });
      return new Response(token, { status: 200, headers: TEXT_HEADERS });
    }
    default:
      return null;
  }
}

function htmlPage(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color-scheme:light dark}body{max-width:48rem;margin:4rem auto;padding:0 1.25rem;line-height:1.6}h1,h2{line-height:1.2}a{color:inherit}nav{margin:2rem 0}small{opacity:.75}
</style>
</head>
<body>${body}</body>
</html>`;
  return new Response(html, { status: 200, headers: HTML_HEADERS });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}
