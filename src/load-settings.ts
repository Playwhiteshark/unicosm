/**
 * Load settings into process.env. Import this first in every entry point.
 *
 * Precedence, highest first: real environment variables, a `.env` in the
 * current folder (development), then the settings file written by setup.
 * Nothing is printed: stdout is the MCP protocol channel.
 */
import { config } from "dotenv";

import { settingsFile } from "./paths.js";

config({ quiet: true });
config({ path: settingsFile(), quiet: true });
