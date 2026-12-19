import { fileURLToPath } from "node:url";
import { writeStaticChangelogs } from "./changelog-build";

export const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

export function syncChangelog(rootDir = repoRoot) {
  return writeStaticChangelogs(rootDir);
}

if (import.meta.main) {
  syncChangelog();
}
