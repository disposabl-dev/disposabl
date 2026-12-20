import { fileURLToPath } from "node:url";
import { writeStaticDocsAndOpenApi } from "./docs-build";

export const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

export function syncStaticDocsAndOpenApi(rootDir = repoRoot) {
  return writeStaticDocsAndOpenApi(rootDir);
}

if (import.meta.main) {
  syncStaticDocsAndOpenApi();
}
