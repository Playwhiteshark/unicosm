#!/usr/bin/env node
/**
 * Bring a Unicosm release into a copy of this repository made by the
 * "Deploy to Cloudflare" button. The copy is a separate repository, not a
 * fork, so nothing else brings releases into it. The "Update Unicosm"
 * workflow (.github/workflows/update-unicosm.yml) runs this, then commits and
 * pushes; Workers Builds deploys the push.
 *
 *   node scripts/update-from-release.mjs [vX.Y.Z]
 *
 * Without a version it takes the latest release of UNICOSM_UPSTREAM (default
 * Playwhiteshark/unicosm). It:
 *   1. stops when the copy already runs that version;
 *   2. brings in every file of the release tag;
 *   3. deletes files the release removed since the copy's own version;
 *   4. keeps the copy's wrangler.jsonc settings (Worker name, account,
 *      routes, resource IDs, vars) while taking the release's bindings,
 *      Durable Object exports and other new settings;
 *   5. leaves .github/workflows alone: GitHub doesn't let a workflow's own
 *      token change workflow files, so it says when a release changed them.
 * It never commits or pushes; the workflow does.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const DEFAULT_UPSTREAM = "Playwhiteshark/unicosm";
const WRANGLER = "wrangler.jsonc";
/** Top-level settings that belong to one deployment, not to a release. */
const DEPLOYMENT_KEYS = ["name", "account_id", "routes", "route", "workers_dev", "preview_urls"];
const WORKFLOWS = ".github/workflows";
const TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Parse JSON with comments and trailing commas, as wrangler.jsonc allows. */
export function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === "\"") inString = false;
    } else if (c === "\"") {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      out += c;
    }
  }
  // Trailing commas: a comma followed only by whitespace before } or ].
  let clean = "";
  inString = false;
  for (let i = 0; i < out.length; i += 1) {
    const c = out[i];
    if (inString) {
      clean += c;
      if (c === "\\") clean += out[++i] ?? "";
      else if (c === "\"") inString = false;
      continue;
    }
    if (c === "\"") inString = true;
    if (c === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j += 1;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    clean += c;
  }
  return JSON.parse(clean);
}

function byBinding(list, key = "binding") {
  return new Map((Array.isArray(list) ? list : []).filter((item) => item && typeof item === "object").map((item) => [item[key], item]));
}

/**
 * The release's wrangler config with the copy's own deployment settings kept.
 * `copy` is the copy's current config, `release` the new release's.
 */
export function mergeWranglerConfig(copy, release) {
  const merged = structuredClone(release);
  for (const key of DEPLOYMENT_KEYS) {
    if (key in copy) merged[key] = structuredClone(copy[key]);
  }
  // Resource IDs Cloudflare or the student filled in, matched by binding name.
  const resourceIds = { kv_namespaces: ["id", "preview_id"], d1_databases: ["database_id", "database_name", "preview_database_id"], r2_buckets: ["bucket_name", "preview_bucket_name"] };
  for (const [section, fields] of Object.entries(resourceIds)) {
    if (!Array.isArray(merged[section])) continue;
    const mine = byBinding(copy[section]);
    for (const item of merged[section]) {
      const own = mine.get(item.binding);
      if (!own) continue;
      for (const field of fields) if (own[field] !== undefined) item[field] = own[field];
    }
  }
  // Values the student set win; variables new in the release are added.
  if (copy.vars && typeof copy.vars === "object") merged.vars = { ...(release.vars ?? {}), ...copy.vars };
  return merged;
}

function git(args, options = {}) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }).trim();
}

/** Paths from a git command run with -z: exact, whatever characters they contain. */
function gitPaths(args) {
  return execFileSync("git", [...args, "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\0").filter(Boolean);
}

async function latestRelease(upstream) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "unicosm-updater" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${upstream}/releases/latest`, { headers });
  if (!response.ok) throw new Error(`Couldn't read the latest release of ${upstream} (HTTP ${response.status}).`);
  const { tag_name: tag } = await response.json();
  if (typeof tag !== "string" || !TAG.test(tag)) throw new Error(`The latest release of ${upstream} has an unexpected tag.`);
  return tag;
}

function fetchTag(upstream, tag) {
  // UNICOSM_UPSTREAM_GIT points at another git address for the same releases (a mirror, or a test).
  const source = process.env.UNICOSM_UPSTREAM_GIT?.trim() || `https://github.com/${upstream}.git`;
  try {
    git(["fetch", "--quiet", "--no-tags", "--force", source, `refs/tags/${tag}:refs/tags/${tag}`]);
    return true;
  } catch {
    return false;
  }
}

export async function main(argv = process.argv.slice(2)) {
  const upstream = (process.env.UNICOSM_UPSTREAM || DEFAULT_UPSTREAM).trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(upstream)) throw new Error("UNICOSM_UPSTREAM must look like owner/repository.");
  const requested = (argv[0] ?? "").trim();
  if (requested && !TAG.test(requested)) throw new Error(`"${requested}" is not a release tag like v1.2.3.`);
  const target = requested || await latestRelease(upstream);

  const current = `v${JSON.parse(fs.readFileSync("package.json", "utf8")).version}`;
  if (current === target) {
    console.log(`Already on ${target}; nothing to update.`);
    return { updated: false, target };
  }
  if (!fetchTag(upstream, target)) throw new Error(`Release ${target} wasn't found in ${upstream}.`);
  const haveCurrentTag = fetchTag(upstream, current);

  const copyWrangler = fs.existsSync(WRANGLER) ? fs.readFileSync(WRANGLER, "utf8") : null;
  const lf = (text) => text.replace(/\r\n/g, "\n").trim();
  const pristine = haveCurrentTag && copyWrangler !== null && lf(copyWrangler) === lf(git(["show", `${current}:${WRANGLER}`]));

  git(["checkout", target, "--", ".", `:(exclude)${WORKFLOWS}`]);
  if (haveCurrentTag) {
    // --no-renames: a moved file counts as deleted at its old path (rename detection would hide it).
    const removed = gitPaths(["diff", "--no-renames", "--name-only", "--diff-filter=D", current, target]).filter((file) => !file.startsWith(`${WORKFLOWS}/`));
    for (const file of removed) git(["--literal-pathspecs", "rm", "--quiet", "--ignore-unmatch", "--", file]);
    if (gitPaths(["diff", "--no-renames", "--name-only", current, target, "--", WORKFLOWS]).length) {
      console.log(`${target} also changes files in ${WORKFLOWS}, which this workflow isn't allowed to update; see "Updating a Worker deployed with the button" in docs/RUN-MODES.md.`);
    }
  } else {
    console.log(`${current} isn't a release of ${upstream}, so files a release deleted can't be told apart; none were removed.`);
  }

  if (copyWrangler !== null && !pristine) {
    const merged = mergeWranglerConfig(parseJsonc(copyWrangler), parseJsonc(fs.readFileSync(WRANGLER, "utf8")));
    fs.writeFileSync(WRANGLER, `// Updated to ${target} by scripts/update-from-release.mjs; your Worker's own settings were kept.\n${JSON.stringify(merged, null, 2)}\n`);
  }
  console.log(`Updated ${current} to ${target}.`);
  return { updated: true, target };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
