import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCurlSnippet,
  buildExampleValue,
  formatOpenApiMarkdown,
  parseOpenApiSpec,
} from "../client/openapi/helpers";
import { resolveApp } from "../one";
import { collectBlog, discoverBlogPaths, formatBlogRssXml, resolveBlogByPath } from "../scripts/blog-build";
import {
  collectDocs,
  discoverDocsPaths,
  formatLlmsFullTxt,
  formatLlmsTxt,
  resolveDocByPath,
  writeStaticDocsAndOpenApi,
} from "../scripts/docs-build";
import { buildOpenApiSpec } from "../scripts/openapi-build";
import { resolveBlogStaticRoute } from "../server/lib/blog";
import { resolveDocsStaticRoute } from "../server/lib/docs";
import { resolveOpenApiStaticRoute } from "../server/lib/openapi";

function makeTempProject(manifest: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-content-test-"));
  mkdirSync(join(dir, "packages/backend"), { recursive: true });
  mkdirSync(join(dir, "apps/app/dist/static"), { recursive: true });
  writeFileSync(join(dir, "disposabl.json"), JSON.stringify(manifest, null, 2));
  return dir;
}

describe("resolveApp platforms", () => {
  test("accepts api platform while keeping targets strictly UI platforms", () => {
    const { targets } = resolveApp({
      name: "Acme",
      id: "com.acme.app",
      scheme: "acme",
      platforms: ["web", "ios", "api", "mcp"],
    });
    expect(targets).toEqual(["web", "ios"]);
  });

  test("rejects unknown platforms", () => {
    expect(() =>
      resolveApp({
        name: "Acme",
        id: "com.acme.app",
        scheme: "acme",
        platforms: ["web", "unknown-platform"],
      }),
    ).toThrow(/unsupported platform/i);
  });
});

describe("OpenAPI 3.1 builder and static routes", () => {
  const spec = buildOpenApiSpec(
    [
      {
        path: "apps/list",
        name: "apps_list",
        kind: "query",
        method: "GET",
        destructive: false,
        description: "List all user apps.",
        platforms: { api: true, mcp: true },
        inputSchema: {
          type: "object",
          properties: {
            limit: { type: "number", description: "Max rows to return." },
          },
          required: [],
        },
        outputSchema: {
          type: "array",
          items: {
            type: "object",
            properties: { id: { type: "string" }, name: { type: "string" } },
            required: ["id", "name"],
          },
        },
      },
      {
        path: "apps/delete",
        name: "apps_delete",
        kind: "action",
        method: "DELETE",
        destructive: true,
        description: "Delete an app permanently.",
        platforms: { api: true, mcp: false },
        inputSchema: {
          type: "object",
          properties: {
            appId: { type: "string", description: 'ID of a document in "apps"' },
          },
          required: ["appId"],
        },
        outputSchema: { type: "object", properties: { deleted: { type: "boolean" } }, required: ["deleted"] },
      },
      {
        path: "internal/mcpOnly",
        name: "internal_mcpOnly",
        kind: "query",
        method: "GET",
        destructive: false,
        description: "Hidden from HTTP API.",
        platforms: { api: false, mcp: true },
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "null" },
      },
    ],
    { name: "Acme", version: "2.0.0" },
  );

  test("emits valid OpenAPI 3.1.0 excluding non-API operations", () => {
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toBe("Acme API");
    expect(spec.info.version).toBe("2.0.0");
    expect(Object.keys(spec.paths)).toEqual(["/api/apps/delete", "/api/apps/list"]);
    expect(spec.paths["/api/apps/list"]?.get?.parameters?.[0]?.name).toBe("limit");
    expect(spec.paths["/api/apps/delete"]?.delete?.requestBody?.required).toBe(true);
    expect(spec.paths["/api/apps/delete"]?.delete?.["x-disposabl-destructive"]).toBe(true);
  });

  test("parses into grouped UI document, examples, snippets, and LLM Markdown", () => {
    const doc = parseOpenApiSpec(spec);
    expect(doc.totalEndpoints).toBe(2);
    expect(doc.groups[0]?.tag).toBe("apps");
    const delOp = doc.groups[0]!.endpoints.find((e) => e.method === "DELETE")!;
    expect(buildCurlSnippet(delOp, "https://acme.convex.site")).toContain("-X DELETE");
    expect(buildExampleValue(delOp.requestSchema)).toEqual({ appId: "apps_id" });
    const md = formatOpenApiMarkdown(spec, "https://acme.convex.site");
    expect(md).toContain("# Acme API");
    expect(md).toContain("DELETE /api/apps/delete");
  });

  test("content-negotiates /openapi between HTML, JSON, and Markdown", async () => {
    const assets: Record<string, string> = {
      "/openapi.html": "<html>openapi</html>",
      "/openapi.json": JSON.stringify(spec),
      "/openapi.md": "# Acme API",
    };
    const serve = async (assetPath: string, contentType: string, opts?: { cors?: boolean }) =>
      assets[assetPath]
        ? new Response(assets[assetPath], {
            headers: {
              "Content-Type": contentType,
              ...(opts?.cors ? { "Access-Control-Allow-Origin": "*" } : {}),
            },
          })
        : null;

    const htmlRes = await resolveOpenApiStaticRoute("/openapi", "text/html", serve);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("Content-Type")).toContain("text/html");

    const jsonRes = await resolveOpenApiStaticRoute("/openapi", "application/json", serve);
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("Content-Type")).toContain("application/json");
    expect(jsonRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const mdRes = await resolveOpenApiStaticRoute("/openapi", "text/markdown", serve);
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");

    const missing = await resolveOpenApiStaticRoute("/openapi/unknown", "text/html", serve);
    expect(missing.status).toBe(404);
  });
});

describe("Empty docs/ and blog/ return 404 by default", () => {
  test("empty folders emit zero static paths and resolve to 404", async () => {
    const dir = makeTempProject({ name: "EmptyApp", platforms: ["web"] });
    try {
      mkdirSync(join(dir, "docs"), { recursive: true });
      mkdirSync(join(dir, "blog"), { recursive: true });
      writeFileSync(join(dir, "docs/.gitkeep"), "");
      writeFileSync(join(dir, "blog/.gitkeep"), "");
      writeFileSync(join(dir, "docs/internal.md"), "---\ndraft: true\n---\n# Secret\n");

      expect(discoverDocsPaths(dir)).toEqual([]);
      expect(discoverBlogPaths(dir)).toEqual([]);

      writeStaticDocsAndOpenApi(dir);
      const dist = join(dir, "apps/app/dist/static");
      expect(existsSync(join(dist, "docs.md"))).toBe(false);
      expect(existsSync(join(dist, "blog.md"))).toBe(false);
      expect(existsSync(join(dist, "openapi.json"))).toBe(false);
      expect(existsSync(join(dist, "llms.txt"))).toBe(false);

      const emptyServe = async () => null;
      expect((await resolveDocsStaticRoute("/docs", "text/html", emptyServe)).status).toBe(404);
      expect((await resolveDocsStaticRoute("/docs/getting-started", "text/html", emptyServe)).status).toBe(404);
      expect((await resolveBlogStaticRoute("/blog", "text/html", emptyServe)).status).toBe(404);
      expect((await resolveBlogStaticRoute("/blog/hello-world", "text/html", emptyServe)).status).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Populated docs/ and blog/ export static LLM-ready files and routes", () => {
  test("discovers pages, exports markdown, search index, RSS, llms.txt, and negotiates formats", async () => {
    const dir = makeTempProject({ name: "Orbit", version: "1.4.0", platforms: ["web", "api"] });
    try {
      mkdirSync(join(dir, "docs/guides"), { recursive: true });
      mkdirSync(join(dir, "blog"), { recursive: true });

      writeFileSync(
        join(dir, "docs/index.md"),
        "---\ntitle: Introduction\ndescription: Welcome to Orbit.\norder: 1\n---\n\n# Introduction\n\n## Quick Start\n\nRun `orbit dev`.\n",
      );
      writeFileSync(
        join(dir, "docs/guides/auth.md"),
        "---\ntitle: Authentication\ndescription: Bearer tokens and OAuth.\norder: 2\n---\n\n# Authentication\n\nPass `Authorization: Bearer`.\n",
      );
      writeFileSync(
        join(dir, "blog/2026-12-20-hello-orbit.md"),
        "---\ntitle: Introducing Orbit\ndescription: Launching fast native apps.\nauthor: Ada\ntags: [release, engineering]\n---\n\n# Introducing Orbit\n\nBuilt with One.js.\n",
      );

      expect(discoverDocsPaths(dir)).toEqual(["/docs", "/docs/guides/auth"]);
      expect(discoverBlogPaths(dir)).toEqual(["/blog", "/blog/hello-orbit"]);

      const docs = collectDocs(dir);
      expect(docs.hasDocs).toBe(true);
      expect(docs.sections.map((s) => s.title)).toEqual(["Getting Started", "Guides"]);
      expect(resolveDocByPath(docs, "/docs").page?.title).toBe("Introduction");
      expect(resolveDocByPath(docs, "/docs/guides/auth").prev?.href).toBe("/docs");

      const blog = collectBlog(dir);
      expect(blog.hasBlog).toBe(true);
      expect(blog.posts[0]?.slug).toBe("hello-orbit");
      expect(blog.posts[0]?.date).toBe("2026-12-20");
      expect(resolveBlogByPath(blog, "/blog").isIndex).toBe(true);
      expect(resolveBlogByPath(blog, "/blog/hello-orbit").post?.author).toBe("Ada");
      expect(formatBlogRssXml(blog, "https://orbit.app")).toContain("<title>Introducing Orbit</title>");

      const written = writeStaticDocsAndOpenApi(dir);
      expect(written?.openApi?.openapi).toBe("3.1.0");
      const dist = join(dir, "apps/app/dist/static");
      expect(existsSync(join(dist, "openapi.json"))).toBe(true);
      expect(existsSync(join(dist, "openapi.md"))).toBe(true);
      expect(existsSync(join(dist, "docs.md"))).toBe(true);
      expect(existsSync(join(dist, "docs/guides/auth.md"))).toBe(true);
      expect(existsSync(join(dist, "docs/search-index.json"))).toBe(true);
      expect(existsSync(join(dist, "blog.md"))).toBe(true);
      expect(existsSync(join(dist, "blog.json"))).toBe(true);
      expect(existsSync(join(dist, "blog/rss.xml"))).toBe(true);
      expect(existsSync(join(dist, "blog/hello-orbit.md"))).toBe(true);
      expect(existsSync(join(dist, "llms.txt"))).toBe(true);
      expect(existsSync(join(dist, "llms-full.txt"))).toBe(true);

      const llms = readFileSync(join(dist, "llms.txt"), "utf8");
      expect(llms).toContain("[Introduction](/docs.md)");
      expect(llms).toContain("[Authentication](/docs/guides/auth.md)");
      expect(llms).toContain("[Introducing Orbit](/blog/hello-orbit.md)");
      expect(llms).toContain("[OpenAPI 3.1 Specification (JSON)](/openapi.json)");

      const llmsFull = formatLlmsFullTxt("Orbit", docs, written!.openApi, blog)!;
      expect(llmsFull).toContain("Introducing Orbit");
      expect(llmsFull).toContain("Bearer tokens and OAuth");

      const llmsDirect = formatLlmsTxt("Orbit", docs, null, null)!;
      expect(llmsDirect).not.toContain("/openapi.json");

      const serve = async (assetPath: string, contentType: string) =>
        assetPath === "/docs/guides/auth.md" || assetPath === "/blog/hello-orbit.md"
          ? new Response("ok", { headers: { "Content-Type": contentType } })
          : null;

      expect((await resolveDocsStaticRoute("/docs/guides/auth", "text/markdown", serve)).status).toBe(200);
      expect((await resolveDocsStaticRoute("/docs/../secrets", "text/html", serve)).status).toBe(404);
      expect((await resolveBlogStaticRoute("/blog/hello-orbit", "text/markdown", serve)).status).toBe(200);
      expect((await resolveBlogStaticRoute("/blog/../secrets", "text/html", serve)).status).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
