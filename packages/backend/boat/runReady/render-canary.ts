import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { signedRunReadySetup } from "../../convex/boat/runReadyRelease";

const [version, imageSha256, rangeManifest, path] = process.argv.slice(2);
if (!version || !/^[0-9a-z][0-9a-z-]{0,79}$/.test(version) ||
    !imageSha256 || !/^[0-9a-f]{64}$/.test(imageSha256) || !rangeManifest || !path) {
  throw new Error("Usage: bun render-canary.ts VERSION IMAGE_SHA256 RANGE_MANIFEST NEW_SETUP_FILE");
}
const setting = process.env.BOAT_RUN_READY_R2;
if (!setting) throw new Error("Configure read-only private R2 access for the canary.");
const manifestSha256 = createHash("sha256").update(readFileSync(rangeManifest)).digest("hex");
const setup = await signedRunReadySetup(setting, { version, imageSha256, manifestSha256, runs: [] });
writeFileSync(path, setup, { flag: "wx", mode: 0o600 });
