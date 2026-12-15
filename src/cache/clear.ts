import "../load-settings.js";

import { DocumentCache } from "./document-cache.js";
import { loadConfig } from "../config.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const cache = new DocumentCache(config.documentCacheDirectory);
  await cache.clear();
  console.log(`Cleared disposable document cache at ${cache.displayPath}.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
