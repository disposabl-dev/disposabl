import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { resolveMcpUiFile, validateMcpUiTarget } from "../eslint-mcp-ui.mjs";
import { exposed } from "../server/lib/functions";
import { normalizeUiTarget } from "../server/lib/mcpApps";

export { resolveMcpUiFile };

export type ResolvedUiSource = {
  slug: string;
  target: string;
  filePath: string;
  mode: "auto-component" | "custom-entry";
  defaultExportHint: string;
  exportName?: string;
  title?: string;
  primaryTool: string;
};

export function collectMcpUiSources(
  backendDir: string,
  modules: Record<string, Record<string, unknown>>,
): { sources: ResolvedUiSource[]; errors: string[] } {
  const appDir = resolve(backendDir, "../../apps/app");
  if (!existsSync(appDir)) return { sources: [], errors: [] };

  const bySlug = new Map<string, ResolvedUiSource>();
  const errors: string[] = [];

  for (const [module, exports] of Object.entries(modules)) {
    for (const [exportName, fn] of Object.entries(exports)) {
      if (!fn || (typeof fn !== "object" && typeof fn !== "function")) continue;
      const def = exposed.get(fn as object);
      if (!def?.platforms || !def.ui) continue;
      if (def.platforms !== true && def.platforms.mcp !== true) continue;

      const config = typeof def.ui === "string" ? { component: def.ui } : def.ui;
      const rawTarget = config.component ?? config.resource ?? "";
      const path = [module.replace(/(^|\/)internal$/, ""), exportName].filter(Boolean).join("/");
      const toolName = path.replaceAll("/", "_");

      let normalized: { slug: string; target: string };
      try {
        normalized = normalizeUiTarget(rawTarget);
      } catch (err) {
        errors.push(`MCP tool "${toolName}": ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      const validationErrors = validateMcpUiTarget({ appDir, rawTarget, exportName: config.export });
      if (validationErrors.length > 0) {
        for (const msg of validationErrors) errors.push(`MCP tool "${toolName}": ${msg}`);
        continue;
      }

      const resolved = resolveMcpUiFile(appDir, normalized.target, normalized.slug);
      if (!resolved) continue;

      const existing = bySlug.get(normalized.slug);
      if (existing) {
        if (config.title) existing.title = config.title;
        if (config.export) existing.exportName = config.export;
        if (def.kind === "query" && toolName.endsWith("_list")) existing.primaryTool = toolName;
      } else {
        bySlug.set(normalized.slug, {
          slug: normalized.slug,
          target: normalized.target,
          filePath: resolved.filePath,
          mode: resolved.mode,
          defaultExportHint: basename(resolved.filePath).replace(/(\.web)?\.tsx?$/i, ""),
          ...(config.export ? { exportName: config.export } : {}),
          ...(config.title ? { title: config.title } : {}),
          primaryTool: toolName,
        });
      }
    }
  }

  return { sources: [...bySlug.values()], errors };
}

export function verifyMcpUiEntries(
  backendDir: string,
  modules: Record<string, Record<string, unknown>>,
): string[] {
  return collectMcpUiSources(backendDir, modules).errors;
}
