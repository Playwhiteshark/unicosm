import rootPackage from "../../../package.json";

/** The release this Worker was built from (the repository's package.json). */
export const UNICOSM_VERSION: string = (rootPackage as { version: string }).version;
