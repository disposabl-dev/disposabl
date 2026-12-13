"use node";

import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";

// Pin the upstream starter, never this backend or a moving branch. Match the
// CLI's pack.mjs exclusions until the unified starter is published on npm.
const revision = "6156b41122fd1b556e04257fc07b34c8c8f0e503";
const prefix = `create-disposabl-app-${revision}/`;
export type Starter = Record<string, Uint8Array>;

export async function createStarter(app: Doc<"apps">): Promise<Starter> {
  const response = await fetch(
    `https://codeload.github.com/disposabl-dev/create-disposabl-app/zip/${revision}`,
    {
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
    },
  );
  if (!response.ok) throw new ConvexError("Could not download the Disposabl starter.");
  const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const files: Starter = {};
  for (const [path, bytes] of Object.entries(archive)) {
    if (!path.startsWith(prefix) || path.endsWith("/")) continue;
    const file = path.slice(prefix.length);
    if (
      file === ".github/workflows/create-disposabl-app.yml" ||
      file.startsWith("packages/create-disposabl-app/")
    )
      continue;
    files[file] = bytes;
  }
  if (!files["disposabl.json"] || !files[".github/workflows/pipeline.yml"]) {
    throw new ConvexError("The Disposabl starter is incomplete.");
  }
  const suffix = createHash("sha256").update(app._id).digest("hex").slice(0, 12);
  const config = {
    ...JSON.parse(Buffer.from(files["disposabl.json"]).toString("utf8")),
    name: app.name,
    id: `dev.disposabl.app${suffix}`,
    scheme: `disposabl-${suffix}`,
    platforms: app.platforms,
  };
  files["disposabl.json"] = Buffer.from(JSON.stringify(config, null, 2) + "\n");
  files[".disposabl-app"] = Buffer.from(`${app._id}\n`);
  return files;
}
