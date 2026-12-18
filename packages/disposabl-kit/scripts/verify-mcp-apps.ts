import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { validateMcpUiTarget } from "../eslint-mcp-ui.mjs";
import { exposed } from "../server/lib/functions";
import { normalizeUiTarget } from "../server/lib/mcpApps";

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

/**
 * Resolves a Convex `ui` string (e.g. `"components/apps/AppsListView"`,
 * `"apps/AppsListView"`, or legacy `"apps-list"`) to a real source file under `apps/app/`.
 */
export function resolveMcpUiFile(
  appDir: string,
  target: string,
  slug: string,
): { filePath: string; mode: "auto-component" | "custom-entry" } | null {
  const customCandidates = [
    join(appDir, "mcp-apps", `${slug}.web.tsx`),
    join(appDir, "mcp-apps", `${slug}.web.ts`),
  ];
  for (const candidate of customCandidates) {
    if (existsSync(candidate)) {
      return { filePath: candidate, mode: "custom-entry" };
    }
  }

  const baseCandidates = [target, target.startsWith("components/") ? null : `components/${target}`].filter(
    (item): item is string => Boolean(item),
  );
  const suffixes = [".web.tsx", ".tsx", ".web.ts", ".ts", "/index.web.tsx", "/index.tsx"];

  for (const base of baseCandidates) {
    for (const suffix of suffixes) {
      const candidate = join(appDir, `${base}${suffix}`);
      if (existsSync(candidate)) {
        return { filePath: candidate, mode: "auto-component" };
      }
    }
  }

  return null;
}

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
      const mcpEnabled = def.platforms === true || def.platforms.mcp === true;
      if (!mcpEnabled) continue;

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

      const validationErrors = validateMcpUiTarget({
        appDir,
        rawTarget,
        exportName: config.export,
      });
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
        // Prefer read-only list/query tool as default refresh action when multiple tools share a view.
        if (def.kind === "query" && toolName.endsWith("_list")) {
          existing.primaryTool = toolName;
        }
      } else {
        const stem = basename(resolved.filePath).replace(/(\.web)?\.tsx?$/i, "");
        bySlug.set(normalized.slug, {
          slug: normalized.slug,
          target: normalized.target,
          filePath: resolved.filePath,
          mode: resolved.mode,
          defaultExportHint: stem,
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
