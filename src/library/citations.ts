/*
 * Citation formatting for Ex Libris Primo records (APA 7, Harvard, Chicago,
 * IEEE, Vancouver).
 *
 * Ported to TypeScript from primo-mcp-server (src/primo_mcp_server/citations.py
 * and the record parsing in models.py) at commit
 * 9637a0d31df506db0aecec181d33c3b09d8c88ac, so the Cloudflare Worker formats
 * citations the same way as the local connector, which runs that server.
 *
 * MIT License
 *
 * Copyright (c) 2026 Gehe Haridas
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

export const CITATION_STYLES = ["apa7", "harvard", "chicago", "ieee", "vancouver"] as const;
export type CitationStyle = (typeof CITATION_STYLES)[number];

/** The fields a citation needs, taken from a Primo `pnx` document. */
export interface CitableRecord {
  recordId: string;
  title: string;
  resourceType: string;
  creators: string[];
  authorsStructured: string[];
  publisher: string;
  creationDate: string;
  doi: string;
  journalTitle: string;
  volume: string;
  issue: string;
  startPage: string;
  endPage: string;
}

type Pnx = Record<string, Record<string, unknown> | undefined>;

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === "string" ? [value] : []);
const firstOf = (value: unknown): string => list(value)[0] ?? "";

/** Read the citation fields from a Primo /pnxs document. */
export function citableFromPrimo(doc: { pnx?: Pnx }): CitableRecord {
  const display = doc.pnx?.display ?? {};
  const control = doc.pnx?.control ?? {};
  const addata = doc.pnx?.addata ?? {};
  const identifiers = list(display.identifier);
  const doiIdentifier = identifiers.find((ident) => ident.toUpperCase().includes("DOI:"));
  const doi = doiIdentifier ? (doiIdentifier.split(/DOI:/i).pop() ?? "").trim() : "";
  const creators = list(display.creator).flatMap((c) => c.split(";").map((part) => part.trim()).filter(Boolean));
  return {
    recordId: firstOf(control.recordid),
    title: firstOf(display.title),
    resourceType: firstOf(display.type),
    creators,
    authorsStructured: list(addata.au),
    publisher: firstOf(display.publisher),
    creationDate: firstOf(display.creationdate) || firstOf(addata.date),
    doi,
    journalTitle: firstOf(addata.jtitle),
    volume: firstOf(addata.volume),
    issue: firstOf(addata.issue),
    startPage: firstOf(addata.spage),
    endPage: firstOf(addata.epage),
  };
}

function initialsOf(first: string, joiner: string, suffix: string): string {
  const letters = first.split(/\s+/).filter(Boolean).map((word) => word[0]!.toUpperCase());
  return letters.join(joiner) + suffix;
}

function lastInitials(creators: string[]): string[] {
  return creators.map((c) => {
    const comma = c.indexOf(",");
    if (comma < 0) return c.trim();
    return `${c.slice(0, comma).trim()}, ${initialsOf(c.slice(comma + 1).trim(), ". ", ".")}`;
  });
}

function authorsApa(creators: string[]): string {
  const f = lastInitials(creators);
  if (!f.length) return "Unknown author";
  if (f.length === 1) return f[0]!;
  if (f.length === 2) return `${f[0]} & ${f[1]}`;
  if (f.length <= 20) return `${f.slice(0, -1).join(", ")}, & ${f[f.length - 1]}`;
  return `${f.slice(0, 19).join(", ")}, ... ${f[f.length - 1]}`;
}

function authorsChicago(creators: string[]): string {
  const f = lastInitials(creators);
  if (!f.length) return "Unknown author";
  if (f.length === 1) return f[0]!;
  if (f.length <= 3) return `${f.slice(0, -1).join(", ")}, and ${f[f.length - 1]}`;
  return `${f[0]} et al.`;
}

function authorsIeee(creators: string[]): string[] {
  return creators.map((c) => {
    const comma = c.indexOf(",");
    if (comma < 0) return c.trim();
    return `${initialsOf(c.slice(comma + 1).trim(), ". ", ".")} ${c.slice(0, comma).trim()}`;
  });
}

function authorsVancouver(creators: string[]): string {
  const f = creators.map((c) => {
    const comma = c.indexOf(",");
    if (comma < 0) return c.trim();
    return `${c.slice(0, comma).trim()} ${initialsOf(c.slice(comma + 1).trim(), "", "")}`;
  });
  if (!f.length) return "Unknown author";
  if (f.length <= 6) return f.join(", ");
  return `${f.slice(0, 6).join(", ")}, et al`;
}

// Changed from upstream (which takes the first four characters): catalogue
// dates such as "[2016]" or "c2016" still give the year.
const year = (r: CitableRecord) => /\d{4}/.exec(r.creationDate ?? "")?.[0] ?? "n.d.";
const authorsOf = (r: CitableRecord) => (r.authorsStructured.length ? r.authorsStructured : r.creators);
// Changed from upstream: library catalogue titles carry a statement of
// responsibility after " / " ("Deep learning / Ian Goodfellow ..."); drop it.
const bareTitle = (r: CitableRecord) => r.title.replace(/\s+\/\s+.*$/, "").replace(/[\s.:;,]+$/, "");

function pages(r: CitableRecord, prefix: string): string {
  if (!r.startPage) return "";
  return `${prefix}${r.startPage}${r.endPage ? `-${r.endPage}` : ""}`;
}

type Formatter = (r: CitableRecord) => string;

const articleApa: Formatter = (r) => {
  const parts = [`${authorsApa(authorsOf(r))} (${year(r)}). ${bareTitle(r)}.`];
  if (r.journalTitle) {
    let info = `*${r.journalTitle}*`;
    if (r.volume) info += `, *${r.volume}*`;
    if (r.issue) info += `(${r.issue})`;
    info += pages(r, ", ");
    parts.push(`${info}.`);
  }
  if (r.doi) parts.push(`https://doi.org/${r.doi}`);
  return parts.join(" ");
};

const bookApa: Formatter = (r) => {
  const parts = [`${authorsApa(authorsOf(r))} (${year(r)}). *${bareTitle(r)}*.`];
  if (r.publisher) parts.push(`${r.publisher}.`);
  if (r.doi) parts.push(`https://doi.org/${r.doi}`);
  return parts.join(" ");
};

const articleHarvard: Formatter = (r) => {
  const parts = [`${authorsApa(authorsOf(r))} (${year(r)}) '${bareTitle(r)}',`];
  if (r.journalTitle) {
    let info = `*${r.journalTitle}*`;
    if (r.volume) info += `, vol. ${r.volume}`;
    if (r.issue) info += `, no. ${r.issue}`;
    info += pages(r, ", pp. ");
    parts.push(`${info}.`);
  }
  if (r.doi) parts.push(`https://doi.org/${r.doi}`);
  return parts.join(" ");
};

const bookHarvard: Formatter = (r) => {
  const parts = [`${authorsApa(authorsOf(r))} (${year(r)}) *${bareTitle(r)}*,`];
  if (r.publisher) parts.push(`${r.publisher}.`);
  return parts.join(" ");
};

const articleChicago: Formatter = (r) => {
  const parts = [`${authorsChicago(authorsOf(r))}. "${bareTitle(r)}."`];
  if (r.journalTitle) {
    let info = `*${r.journalTitle}*`;
    if (r.volume) info += ` ${r.volume}`;
    if (r.issue) info += `, no. ${r.issue}`;
    info += ` (${year(r)})`;
    info += pages(r, ": ");
    parts.push(`${info}.`);
  }
  if (r.doi) parts.push(`https://doi.org/${r.doi}`);
  return parts.join(" ");
};

const bookChicago: Formatter = (r) => {
  const parts = [`${authorsChicago(authorsOf(r))}. *${bareTitle(r)}*.`];
  parts.push(r.publisher ? `${r.publisher}, ${year(r)}.` : `${year(r)}.`);
  return parts.join(" ");
};

function ieeeAuthorsArticle(authors: string[]): string {
  if (!authors.length) return "Unknown author";
  if (authors.length === 1) return authors[0]!;
  if (authors.length <= 3) return `${authors.slice(0, -1).join(", ")}, and ${authors[authors.length - 1]}`;
  return `${authors[0]} et al.`;
}

const articleIeee: Formatter = (r) => {
  const parts = [`${ieeeAuthorsArticle(authorsIeee(authorsOf(r)))}, "${bareTitle(r)},"`];
  if (r.journalTitle) {
    let info = `*${r.journalTitle}*`;
    if (r.volume) info += `, vol. ${r.volume}`;
    if (r.issue) info += `, no. ${r.issue}`;
    info += pages(r, ", pp. ");
    parts.push(`${info}, ${year(r)}.`);
  }
  if (r.doi) parts.push(`doi: ${r.doi}.`);
  return parts.join(" ");
};

const bookIeee: Formatter = (r) => {
  const authors = authorsIeee(authorsOf(r));
  const names = authors.length ? `${authors.slice(0, 3).join(", ")}${authors.length > 3 ? " et al." : ""}` : "Unknown author";
  const parts = [`${names}, *${bareTitle(r)}*.`];
  parts.push(r.publisher ? `${r.publisher}, ${year(r)}.` : `${year(r)}.`);
  return parts.join(" ");
};

const articleVancouver: Formatter = (r) => {
  const parts = [`${authorsVancouver(authorsOf(r))}. ${bareTitle(r)}.`];
  if (r.journalTitle) {
    let info = `${r.journalTitle}. ${year(r)}`;
    if (r.volume) info += `;${r.volume}`;
    if (r.issue) info += `(${r.issue})`;
    info += pages(r, ":");
    parts.push(`${info}.`);
  }
  if (r.doi) parts.push(`doi:${r.doi}`);
  return parts.join(" ");
};

const bookVancouver: Formatter = (r) => {
  const parts = [`${authorsVancouver(authorsOf(r))}. ${bareTitle(r)}.`];
  parts.push(r.publisher ? `${r.publisher}; ${year(r)}.` : `${year(r)}.`);
  return parts.join(" ");
};

const STYLES: Record<CitationStyle, { article: Formatter; book: Formatter }> = {
  apa7: { article: articleApa, book: bookApa },
  harvard: { article: articleHarvard, book: bookHarvard },
  chicago: { article: articleChicago, book: bookChicago },
  ieee: { article: articleIeee, book: bookIeee },
  vancouver: { article: articleVancouver, book: bookVancouver },
};

/** Format one record in a style; articles and reviews use the article form, everything else the book form. */
export function formatCitation(record: CitableRecord, style: CitationStyle = "apa7"): string {
  const formatters = STYLES[style] ?? STYLES.apa7;
  const kind = ["article", "review", "newspaper_article"].includes(record.resourceType.toLowerCase()) ? "article" : "book";
  return formatters[kind](record);
}
