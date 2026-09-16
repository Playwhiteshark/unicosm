import { loadConfig } from "../config.js";
import {
  UNION_ACCOUNT_SECTIONS,
  UnionBrowserClient,
} from "../union/browser-client.js";

async function main(): Promise<void> {
  const config = loadConfig().union;
  const browser = new UnionBrowserClient(config);

  try {
    const status = await browser.status();
    const sections: Array<Record<string, unknown>> = [];

    for (const section of UNION_ACCOUNT_SECTIONS) {
      try {
        const result = await browser.accountSection(section);
        sections.push({
          section,
          ok: true,
          accountPath: result.accountPath,
          textChars: result.text.length,
          truncated: result.truncated,
        });
      } catch (error) {
        sections.push({
          section,
          ok: false,
          error: sanitize(error),
        });
      }
    }

    console.log(JSON.stringify({
      ok: sections.every((section) => section.ok === true),
      status,
      sections,
      privateContentPrinted: false,
      note: "This verifier checks authenticated section reachability and text extraction shape only. It does not print memberships, bookings, tickets, orders, submissions, election data, or saved-item contents.",
    }, null, 2));

    if (sections.some((section) => section.ok !== true)) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

function sanitize(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\r\n\t]+/g, " ").trim().slice(0, 500);
}

main().catch((error: unknown) => {
  console.error(`Students' Union account verification failed: ${sanitize(error)}`);
  process.exitCode = 1;
});
