import type { BunPlugin } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { collectMcpUiSources, type ResolvedUiSource } from "./verify-mcp-apps";

const CUSTOM_ENTRY_GLOB = new Bun.Glob("*.web.{ts,tsx}");

const INLINE_ASSET_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function humanizeTitle(name: string): string {
  return name
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Strips viewport-height declarations (e.g. `height: 100vh`, `min-height: 100dvh`)
 * when reusing the app's own `theme.css` inside an auto-resizing MCP App iframe.
 */
function sanitizeCssForMcpIframe(css: string): string {
  return css.replace(/\b(?:min-|max-)?height\s*:\s*[^;{}]*\b\d+(?:\.\d+)?[dsl]?vh\b[^;{}]*;?/gi, "");
}

function createMcpAppPlugins(options: {
  appDir: string;
  kitDir: string;
  virtualEntryId?: string;
  virtualEntryCode?: string;
}): BunPlugin[] {
  const shimPath = join(options.kitDir, "client/one-mcp-shim.web.tsx");
  const plugins: BunPlugin[] = [
    {
      name: "mcp-apps-single-react",
      setup(build) {
        build.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({
          path: Bun.resolveSync(path, options.appDir),
        }));
      },
    },
    {
      name: "mcp-apps-one-shim",
      setup(build) {
        build.onResolve({ filter: /^one(\/ui)?$/ }, () => ({ path: shimPath }));
      },
    },
    {
      name: "mcp-apps-inline-assets",
      setup(build) {
        build.onLoad({ filter: /\.(jpe?g|png|webp|gif|svg|woff2)$/i }, ({ path }) => {
          const mime = INLINE_ASSET_MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
          const dataUrl = `data:${mime};base64,${readFileSync(path).toString("base64")}`;
          return {
            contents: `export default ${JSON.stringify(dataUrl)};`,
            loader: "js",
          };
        });
      },
    },
  ];

  if (options.virtualEntryId && options.virtualEntryCode) {
    const id = options.virtualEntryId;
    const code = options.virtualEntryCode;
    plugins.unshift({
      name: "mcp-apps-virtual-entry",
      setup(build) {
        build.onResolve({ filter: new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }, () => ({
          path: id,
          namespace: "mcp-app-entry",
        }));
        build.onLoad({ filter: /.*/, namespace: "mcp-app-entry" }, () => ({
          contents: code,
          loader: "tsx",
          resolveDir: options.appDir,
        }));
      },
    });
  }

  return plugins;
}

export type BuiltMcpApp = {
  name: string;
  entryPath: string;
  outputPath: string;
  bytes: number;
};

async function discoverAutoSources(appDir: string): Promise<ResolvedUiSource[]> {
  const backendDir = resolve(appDir, "../../packages/backend");
  const platformsPath = join(backendDir, "platforms.generated.ts");
  if (!existsSync(platformsPath)) return [];
  const imported = (await import(pathToFileURL(platformsPath).href)) as {
    default?: Record<string, Record<string, unknown>>;
  };
  const { sources, errors } = collectMcpUiSources(backendDir, imported.default ?? {});
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
  return sources;
}

export async function buildMcpApps(options?: {
  appDir?: string;
  outDir?: string;
}): Promise<BuiltMcpApp[]> {
  const appDir = resolve(options?.appDir ?? process.cwd());
  const kitDir = resolve(import.meta.dir, "..");
  const outDir = resolve(options?.outDir ?? join(appDir, "dist/static/_mcp-apps"));
  const themeCssPath = join(appDir, "components/theme.css");
  const kitCssPath = join(kitDir, "client/mcp-app.css");
  const hostModulePath = join(kitDir, "client/mcp-app-host.web.tsx");

  const targets = new Map<string, ResolvedUiSource>();

  for (const source of await discoverAutoSources(appDir)) {
    targets.set(source.slug, source);
  }

  // Also support optional manual entries under apps/app/mcp-apps/*.web.{ts,tsx}
  const customDir = join(appDir, "mcp-apps");
  if (existsSync(customDir)) {
    for (const file of [...CUSTOM_ENTRY_GLOB.scanSync({ cwd: customDir })].sort()) {
      const slug = basename(file).replace(/\.web\.tsx?$/, "");
      if (!targets.has(slug)) {
        targets.set(slug, {
          slug,
          target: `mcp-apps/${slug}`,
          filePath: join(customDir, file),
          mode: "custom-entry",
          defaultExportHint: slug,
          primaryTool: slug,
        });
      }
    }
  }

  if (targets.size === 0) {
    rmSync(outDir, { recursive: true, force: true });
    return [];
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const sharedThemeCss = existsSync(themeCssPath)
    ? sanitizeCssForMcpIframe(readFileSync(themeCssPath, "utf8"))
    : "";
  const baseKitCss = existsSync(kitCssPath) ? readFileSync(kitCssPath, "utf8") : "";

  const built: BuiltMcpApp[] = [];

  for (const target of targets.values()) {
    const title = target.title ?? humanizeTitle(target.slug);
    let entrypoint = target.filePath;
    let virtualEntryId: string | undefined;
    let virtualEntryCode: string | undefined;

    if (target.mode === "auto-component") {
      virtualEntryId = `__mcp_app_entry_${target.slug.replace(/[^a-z0-9]/gi, "_")}.tsx`;
      entrypoint = virtualEntryId;
      const exportName = target.exportName ?? target.defaultExportHint;
      virtualEntryCode = [
        `import { mountAutoMcpApp } from ${JSON.stringify(hostModulePath)};`,
        `import * as TargetMod from ${JSON.stringify(target.filePath)};`,
        `const Component = TargetMod[${JSON.stringify(exportName)}] ?? TargetMod.default ?? Object.values(TargetMod).find((v) => typeof v === "function");`,
        `if (!Component) throw new Error(${JSON.stringify(`No React component export found in ${target.filePath}`)});`,
        `mountAutoMcpApp({ Component, appName: ${JSON.stringify(title)}, primaryTool: ${JSON.stringify(target.primaryTool)} });`,
      ].join("\n");
    }

    const result = await Bun.build({
      entrypoints: [entrypoint],
      target: "browser",
      format: "esm",
      minify: true,
      splitting: false,
      plugins: createMcpAppPlugins({
        appDir,
        kitDir,
        virtualEntryId,
        virtualEntryCode,
      }),
      define: {
        "process.env.NODE_ENV": JSON.stringify("production"),
      },
    });

    if (!result.success) {
      const details = result.logs.map((log) => log.message).join("\n");
      throw new Error(`Failed to build MCP App "${target.slug}" (${target.filePath}):\n${details}`);
    }

    const cssChunks: string[] = [];
    if (target.mode === "auto-component") {
      if (baseKitCss) cssChunks.push(baseKitCss);
      if (sharedThemeCss) cssChunks.push(sharedThemeCss);
    }
    let jsCode = "";

    for (const output of result.outputs) {
      if (output.kind === "entry-point") {
        jsCode = await output.text();
      } else if (output.path.endsWith(".css")) {
        cssChunks.push(sanitizeCssForMcpIframe(await output.text()));
      }
    }

    if (!jsCode) {
      throw new Error(`MCP App "${target.slug}" produced no JavaScript bundle.`);
    }

    const inlineCss = cssChunks.join("\n").replaceAll("</style", "<\\/style");
    const inlineJs = jsCode.replaceAll("</script", "<\\/script");
    const html = [
      "<!doctype html>",
      '<html lang="en">',
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<title>${escapeHtml(title)}</title>`,
      ...(inlineCss ? [`<style>${inlineCss}</style>`] : []),
      "</head>",
      "<body>",
      '<div id="root"></div>',
      `<script type="module">${inlineJs}</script>`,
      "</body>",
      "</html>",
      "",
    ].join("\n");

    const outputPath = join(outDir, `${target.slug}.html`);
    writeFileSync(outputPath, html, "utf8");
    built.push({
      name: target.slug,
      entryPath: target.filePath,
      outputPath,
      bytes: Buffer.byteLength(html, "utf8"),
    });
  }

  return built;
}

if (import.meta.main) {
  const results = await buildMcpApps();
  for (const item of results) {
    const kb = (item.bytes / 1024).toFixed(1);
    console.log(`Built MCP App "${item.name}" → ${item.outputPath} (${kb} KiB)`);
  }
}
