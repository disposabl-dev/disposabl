import type { BunPlugin } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

const ENTRY_GLOB = new Bun.Glob("*.web.{ts,tsx}");

const INLINE_ASSET_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function createMcpAppPlugins(appDir: string): BunPlugin[] {
  return [
    {
      name: "mcp-apps-single-react",
      setup(build) {
        build.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({
          path: Bun.resolveSync(path, appDir),
        }));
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
}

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

export type BuiltMcpApp = {
  name: string;
  entryPath: string;
  outputPath: string;
  bytes: number;
};

export async function buildMcpApps(options?: {
  appDir?: string;
  outDir?: string;
}): Promise<BuiltMcpApp[]> {
  const appDir = resolve(options?.appDir ?? process.cwd());
  const srcDir = join(appDir, "mcp-apps");
  const outDir = resolve(options?.outDir ?? join(appDir, "dist/static/_mcp-apps"));

  if (!existsSync(srcDir)) {
    return [];
  }

  const entries = [...ENTRY_GLOB.scanSync({ cwd: srcDir })].sort();
  if (entries.length === 0) {
    return [];
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const built: BuiltMcpApp[] = [];

  for (const file of entries) {
    const name = basename(file).replace(/\.web\.tsx?$/, "");
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
      throw new Error(
        `Invalid MCP App filename "${file}". Use letters, numbers, hyphens, or underscores before ".web.tsx".`,
      );
    }
    const entryPath = join(srcDir, file);
    const result = await Bun.build({
      entrypoints: [entryPath],
      target: "browser",
      format: "esm",
      minify: true,
      splitting: false,
      plugins: createMcpAppPlugins(appDir),
      define: {
        "process.env.NODE_ENV": JSON.stringify("production"),
      },
    });

    if (!result.success) {
      const details = result.logs.map((log) => log.message).join("\n");
      throw new Error(`Failed to build MCP App "${name}" (${entryPath}):\n${details}`);
    }

    const cssChunks: string[] = [];
    let jsCode = "";

    for (const output of result.outputs) {
      if (output.kind === "entry-point") {
        jsCode = await output.text();
      } else if (output.path.endsWith(".css")) {
        cssChunks.push(await output.text());
      }
    }

    if (!jsCode) {
      throw new Error(`MCP App "${name}" produced no JavaScript bundle.`);
    }

    const inlineCss = cssChunks.join("\n").replaceAll("</style", "<\\/style");
    const inlineJs = jsCode.replaceAll("</script", "<\\/script");
    const html = [
      "<!doctype html>",
      '<html lang="en">',
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<title>${escapeHtml(humanizeTitle(name))}</title>`,
      ...(inlineCss ? [`<style>${inlineCss}</style>`] : []),
      "</head>",
      "<body>",
      '<div id="root"></div>',
      `<script type="module">${inlineJs}</script>`,
      "</body>",
      "</html>",
      "",
    ].join("\n");

    const outputPath = join(outDir, `${name}.html`);
    writeFileSync(outputPath, html, "utf8");
    built.push({
      name,
      entryPath,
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
