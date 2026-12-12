import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

// One 3.2.5 follows source maps to uncompiled TypeScript on native targets.
// Keep resolution on the published JS where relative .js imports exist.
for (const name of ["convex", "convex-helpers", "@convex-dev/auth"]) {
  const dist = join("node_modules", name, "dist");
  if (!existsSync(dist)) continue;
  for (const path of readdirSync(dist, { recursive: true })) {
    if (path.endsWith(".map")) unlinkSync(join(dist, path));
  }
}
