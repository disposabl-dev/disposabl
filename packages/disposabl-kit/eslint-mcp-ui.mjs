import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

const TARGET_PATH_RE = /^[a-z0-9][a-z0-9/_-]*$/i;
const FORBIDDEN_MCP_IMPORTS = new Set(["convex/react", "@convex-dev/auth/react"]);
const COMPONENT_SUFFIXES = [".web.tsx", ".tsx", ".web.ts", ".ts", "/index.web.tsx", "/index.tsx"];
const LOCAL_IMPORT_SUFFIXES = [
  "",
  ".web.tsx",
  ".tsx",
  ".web.ts",
  ".ts",
  ".web.jsx",
  ".jsx",
  ".web.js",
  ".js",
  "/index.web.tsx",
  "/index.tsx",
  "/index.web.ts",
  "/index.ts",
];

function toKebab(segment) {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/_+/g, "-")
    .toLowerCase();
}

export function normalizeUiTarget(raw) {
  const trimmed = String(raw)
    .trim()
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/(\.web)?\.(tsx|ts|jsx|js|html)$/i, "");

  if (!trimmed || trimmed.includes("..") || !TARGET_PATH_RE.test(trimmed)) {
    return null;
  }

  const parts = trimmed
    .replace(/^components\//i, "")
    .split("/")
    .filter(Boolean)
    .map(toKebab);

  const deduped = [];
  for (const part of parts) {
    const prev = deduped[deduped.length - 1];
    if (prev && (part === prev || part.startsWith(`${prev}-`))) {
      deduped[deduped.length - 1] = part;
    } else {
      deduped.push(part);
    }
  }

  return { slug: deduped.join("-").replace(/-+/g, "-"), target: trimmed };
}

export function resolveMcpUiFile(appDir, target, slug) {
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
    Boolean,
  );

  for (const base of baseCandidates) {
    for (const suffix of COMPONENT_SUFFIXES) {
      const candidate = join(appDir, `${base}${suffix}`);
      if (existsSync(candidate)) {
        return { filePath: candidate, mode: "auto-component" };
      }
    }
  }

  return null;
}

function stripComments(source) {
  // Remove block comments and line comments while avoiding stripping inside simple strings
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function extractValueExports(source) {
  const clean = stripComments(source);
  const exports = new Set();
  let hasDefault = false;

  if (/\bexport\s+default\b/.test(clean)) {
    hasDefault = true;
    exports.add("default");
  }

  for (const match of clean.matchAll(
    /\bexport\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
  )) {
    exports.add(match[1]);
  }

  for (const match of clean.matchAll(/\bexport\s*(?!type\b)\{([^}]+)\}/g)) {
    for (const part of match[1].split(",")) {
      const item = part.trim();
      if (!item || /^type\s+/.test(item)) continue;
      const alias = item.match(/\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
      const name = alias ? alias[1] : item.match(/^([A-Za-z_$][A-Za-z0-9_$]*)$/)?.[1];
      if (!name) continue;
      if (name === "default") hasDefault = true;
      exports.add(name);
    }
  }

  return { hasDefault, exports };
}

function extractValueImportSpecifiers(source) {
  const clean = stripComments(source);
  const specifiers = [];

  // Match `import ... from "spec"` and `export ... from "spec"`, skipping `import type` / `export type`
  for (const match of clean.matchAll(
    /\b(?:import|export)\s+(?!type\b)[\s\S]*?\bfrom\s*["']([^"']+)["']/g,
  )) {
    // Exclude imports where every named binding is `type X` (e.g. `import { type Foo } from "..."`)
    const stmt = match[0];
    const braceMatch = stmt.match(/\{([^}]+)\}/);
    if (braceMatch && !/^import\s+[A-Za-z_$*]/.test(stmt)) {
      const items = braceMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length > 0 && items.every((s) => /^type\s+/.test(s))) {
        continue;
      }
    }
    specifiers.push(match[1]);
  }

  return specifiers;
}

function resolveLocalImport(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier);
  for (const suffix of LOCAL_IMPORT_SUFFIXES) {
    const candidate = `${base}${suffix}`;
    if (existsSync(candidate) && /\.(?:tsx?|jsx?|mjs|cjs)$/.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

function findForbiddenImportChain(entryFile, maxFiles = 200) {
  const visited = new Set([entryFile]);
  const queue = [{ file: entryFile, chain: [basename(entryFile)] }];

  while (queue.length > 0 && visited.size <= maxFiles) {
    const { file, chain } = queue.shift();
    let source;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }

    for (const spec of extractValueImportSpecifiers(source)) {
      if (FORBIDDEN_MCP_IMPORTS.has(spec)) {
        return [...chain, spec];
      }
      if (!spec.startsWith(".")) continue;
      const next = resolveLocalImport(file, spec);
      if (!next || visited.has(next)) continue;
      visited.add(next);
      queue.push({ file: next, chain: [...chain, basename(next)] });
    }
  }

  return null;
}

function suggestNearbyComponents(appDir, target) {
  const normalizedTarget = target.startsWith("components/") ? target : `components/${target}`;
  const dir = resolve(appDir, dirname(normalizedTarget));
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((f) => /\.(?:web\.)?tsx$/.test(f))
      .map((f) => {
        const stem = f.replace(/(?:\.web)?\.tsx$/, "");
        const relDir = relative(appDir, dir).replaceAll("\\", "/");
        return relDir ? `${relDir}/${stem}` : stem;
      })
      .sort()
      .slice(0, 5);
  } catch {
    return [];
  }
}

/**
 * Validates a `ui` target against `apps/app/` and returns an array of error messages.
 */
export function validateMcpUiTarget({ appDir, rawTarget, exportName }) {
  if (!existsSync(appDir)) return [];

  const normalized = normalizeUiTarget(rawTarget);
  if (!normalized) {
    return [
      `Invalid MCP App ui target "${rawTarget}". Use a relative component path under apps/app/ (e.g. "components/apps/AppsListView").`,
    ];
  }

  const resolved = resolveMcpUiFile(appDir, normalized.target, normalized.slug);
  if (!resolved) {
    const suggestions = suggestNearbyComponents(appDir, normalized.target);
    const hint = suggestions.length ? ` Available in that folder: ${suggestions.join(", ")}.` : "";
    return [
      `MCP App ui target "${rawTarget}" was not found under apps/app/${normalized.target}.tsx (or apps/app/components/${normalized.target}.tsx).${hint}`,
    ];
  }

  const relFile = relative(appDir, resolved.filePath).replaceAll("\\", "/");
  let source;
  try {
    source = readFileSync(resolved.filePath, "utf8");
  } catch (err) {
    return [`Unable to read MCP App component "apps/app/${relFile}": ${err.message}`];
  }

  const errors = [];

  if (resolved.mode === "auto-component") {
    const stem = basename(resolved.filePath).replace(/(\.web)?\.tsx?$/i, "");
    const { hasDefault, exports } = extractValueExports(source);

    if (exportName) {
      if (!exports.has(exportName)) {
        const available = [...exports].join(", ") || "none";
        errors.push(
          `MCP App component "apps/app/${relFile}" does not export "${exportName}" (found exports: ${available}).`,
        );
      }
    } else {
      const hasComponentExport =
        hasDefault || exports.has(stem) || [...exports].some((name) => /^[A-Z]/.test(name));
      if (!hasComponentExport) {
        errors.push(
          `MCP App target "apps/app/${relFile}" has no React component export (expected default export, "${stem}", or a PascalCase component export).`,
        );
      }
    }
  }

  const forbiddenChain = findForbiddenImportChain(resolved.filePath);
  if (forbiddenChain) {
    errors.push(
      `MCP App component "apps/app/${relFile}" depends on "${forbiddenChain[forbiddenChain.length - 1]}" (${forbiddenChain.join(" → ")}), which cannot run inside a sandboxed MCP iframe without ConvexProvider. Use a shared *View component reading useMcpApp() from "@disposabl/kit/client/mcp".`,
    );
  }

  return errors;
}

function getProperty(objNode, key) {
  if (!objNode || objNode.type !== "ObjectExpression") return null;
  for (const prop of objNode.properties) {
    if (prop.type !== "Property" || prop.computed) continue;
    const name =
      prop.key.type === "Identifier"
        ? prop.key.name
        : prop.key.type === "Literal" && typeof prop.key.value === "string"
          ? prop.key.value
          : null;
    if (name === key) return prop;
  }
  return null;
}

function readStaticString(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value?.cooked ?? null;
  }
  return null;
}

function isMcpEnabledNode(platformsProp) {
  if (!platformsProp) return false;
  const val = platformsProp.value;
  if (val.type === "Literal") return val.value === true;
  if (val.type === "ObjectExpression") {
    const mcpProp = getProperty(val, "mcp");
    if (!mcpProp) return false;
    return mcpProp.value.type === "Literal" ? mcpProp.value.value === true : true;
  }
  // Dynamic expression: don't false-positive
  return true;
}

function findAppDir(filename) {
  let dir = dirname(resolve(filename));
  for (let i = 0; i < 10; i++) {
    const candidate = join(dir, "apps/app");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function isExposedBuilderCall(callee) {
  const names = new Set(["internalQuery", "internalMutation", "internalAction"]);
  if (callee.type === "Identifier") return names.has(callee.name);
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return names.has(callee.property.name);
  }
  return false;
}

export const disposablMcpUiPlugin = {
  meta: {
    name: "disposabl",
    version: "1.0.0",
  },
  rules: {
    "valid-mcp-ui": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Validate that Convex MCP `ui` metadata points to an existing, valid, MCP-compatible React component under apps/app/.",
        },
        schema: [],
      },
      create(context) {
        const filename = context.filename ?? context.getFilename?.();
        const appDir = filename && filename !== "<input>" ? findAppDir(filename) : null;

        return {
          CallExpression(node) {
            if (!isExposedBuilderCall(node.callee)) return;
            const arg = node.arguments[0];
            if (!arg || arg.type !== "ObjectExpression") return;

            const uiProp = getProperty(arg, "ui");
            if (!uiProp) return;

            const platformsProp = getProperty(arg, "platforms");
            if (!isMcpEnabledNode(platformsProp)) {
              context.report({
                node: uiProp,
                message:
                  'Cannot set `ui` without enabling MCP (`platforms: true` or `platforms: { mcp: true }`).',
              });
              return;
            }

            let rawTarget = null;
            let reportNode = uiProp.value;
            let exportName;

            const directString = readStaticString(uiProp.value);
            if (directString !== null) {
              rawTarget = directString;
            } else if (uiProp.value.type === "ObjectExpression") {
              const compProp = getProperty(uiProp.value, "component") ?? getProperty(uiProp.value, "resource");
              if (!compProp) {
                context.report({
                  node: uiProp.value,
                  message:
                    'MCP `ui` object must specify a `component` path (e.g. `ui: { component: "components/apps/AppsListView" }`).',
                });
                return;
              }
              const compStr = readStaticString(compProp.value);
              if (compStr === null) {
                context.report({
                  node: compProp.value,
                  message: "MCP `ui.component` must be a static string literal so it can be validated and bundled at build time.",
                });
                return;
              }
              rawTarget = compStr;
              reportNode = compProp.value;

              const exportProp = getProperty(uiProp.value, "export");
              if (exportProp) {
                const expStr = readStaticString(exportProp.value);
                if (expStr === null || !expStr.trim()) {
                  context.report({
                    node: exportProp.value,
                    message: "MCP `ui.export` must be a non-empty static string literal.",
                  });
                  return;
                }
                exportName = expStr.trim();
              }
            } else {
              context.report({
                node: uiProp.value,
                message:
                  'MCP `ui` must be a static component path string (e.g. `ui: "components/apps/AppsListView"`) or an object with `{ component: "..." }`.',
              });
              return;
            }

            if (!appDir) return;

            const errors = validateMcpUiTarget({ appDir, rawTarget, exportName });
            for (const message of errors) {
              context.report({ node: reportNode, message });
            }
          },
        };
      },
    },
  },
};
