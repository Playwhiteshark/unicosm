/**
 * Load settings into process.env. Import this first in every entry point.
 *
 * Precedence, highest first: real environment variables, a `.env` in the
 * current folder (development), then the settings file written by setup.
 * Nothing is printed: stdout is the MCP protocol channel.
 */
import { config } from "dotenv";

import { DEFAULT_INSTITUTION_HOSTS } from "./hosted/egress-protocol.js";
import { applyLegacySettingNames, settingsFile } from "./paths.js";
import { loadProfile } from "./profiles.js";

// Settings named STUDY_CONNECTOR_* (before the rename) still work as UNICOSM_*.
config({ quiet: true });
applyLegacySettingNames();
config({ path: settingsFile(), quiet: true });
applyLegacySettingNames();

// Another university's domains for the home connection, from its profile.
if (!process.env.UNICOSM_EGRESS_HOSTS) {
  try {
    const hosts = loadProfile().egressHosts;
    if (hosts?.length && hosts.join(",") !== DEFAULT_INSTITUTION_HOSTS.join(",")) process.env.UNICOSM_EGRESS_HOSTS = hosts.join(",");
  } catch {
    // A missing or broken profile is reported where the settings are used.
  }
}
