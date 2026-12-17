/**
 * Load settings into process.env. Import this first in every entry point.
 *
 * Precedence, highest first: real environment variables, a `.env` in the
 * current folder (development), then the settings file written by setup.
 * Nothing is printed: stdout is the MCP protocol channel.
 */
import { config } from "dotenv";

import { applyLegacySettingNames, settingsFile } from "./paths.js";

// Settings named STUDY_CONNECTOR_* (before the rename) still work as UNICOSM_*.
config({ quiet: true });
applyLegacySettingNames();
config({ path: settingsFile(), quiet: true });
applyLegacySettingNames();

