import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { exposed } from "../server/lib/functions";
import { normalizeResourceName } from "../server/lib/mcpApps";

export function verifyMcpUiEntries(
  backendDir: string,
  modules: Record<string, Record<string, unknown>>,
): string[] {
  const appDir = resolve(backendDir, "../../apps/app");
  if (!existsSync(appDir)) return [];

  const mcpAppsDir = join(appDir, "mcp-apps");
  const errors: string[] = [];

  for (const [module, exports] of Object.entries(modules)) {
    for (const [exportName, fn] of Object.entries(exports)) {
      if (!fn || (typeof fn !== "object" && typeof fn !== "function")) continue;
      const def = exposed.get(fn as object);
      if (!def?.platforms || !def.ui) continue;
      const mcpEnabled = def.platforms === true || def.platforms.mcp === true;
      if (!mcpEnabled) continue;

      const rawName = typeof def.ui === "string" ? def.ui : def.ui.resource;
      const path = [module.replace(/(^|\/)internal$/, ""), exportName].filter(Boolean).join("/");
      const toolName = path.replaceAll("/", "_");

      let name: string;
      try {
        name = normalizeResourceName(rawName);
      } catch (err) {
        errors.push(`MCP tool "${toolName}": ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      const tsxPath = join(mcpAppsDir, `${name}.web.tsx`);
      const tsPath = join(mcpAppsDir, `${name}.web.ts`);
      if (!existsSync(tsxPath) && !existsSync(tsPath)) {
        errors.push(
          `MCP tool "${toolName}" declares ui: "${name}", but neither apps/app/mcp-apps/${name}.web.tsx nor apps/app/mcp-apps/${name}.web.ts exists.`,
        );
      }
    }
  }

  return errors;
}
