import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { DocNavItem, DocNavSection, DocSearchEntry } from "../client/docs/types";
import { formatOpenApiMarkdown } from "../client/openapi/helpers";
import type { OpenApiSpec } from "../client/openapi/types";
import {
  collectBlog,
  discoverBlogPaths,
  formatBlogIndexMarkdown,
  formatBlogRssXml,
  type CollectedBlog,
} from "./blog-build";
import { collectOpenApiSpec, isApiPlatformEnabled, readProjectManifest } from "./openapi-build";

export { discoverBlogPaths };

export interface RawDocPage {
  slug: string;
  href: string;
  mdHref: string;
  filePath: string;
  relPath: string;
  title: string;
  description?: string;
  sectionId: string;
  sectionTitle: string;
  sectionOrder: number;
  order: number;
  badge?: string;
  body: string;
  markdown: string;
  headings: Array<{ depth: number; title: string; id: string }>;
  excerpt: string;
}

export interface CollectedDocs {
  appName: string;
  hasDocs: boolean;
  pages: RawDocPage[];
  sections: DocNavSection[];
  searchIndex: DocSearchEntry[];
}

interface FolderMeta {
  title?: string;
  order?: number;
  pages?: string[];
}

const DOC_EXTENSIONS = new Set([".md", ".mdx"]);

function stripQuotes(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
}

function humanizeSlug(segment: string): string {
  return segment
    .replace(/^\d+[-_]+/, "")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function splitFrontmatter(source: string): {
  meta: Record<string, unknown>;
  body: string;
} {
  const text = source.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { meta: {}, body: text };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { meta: {}, body: text };
  const meta: Record<string, unknown> = {};
  try {
    const parsed = Bun.YAML.parse(text.slice(4, end));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        meta[k.trim().toLowerCase()] = v;
      }
    }
  } catch {
    // Ignore malformed frontmatter.
  }
  const rest = text.slice(end + 4);
  return { meta, body: rest.startsWith("\n") ? rest.slice(1) : rest };
}

function extractFirstHeading(body: string): string | undefined {
  const m = /^#\s+(.+)$/m.exec(body);
  return m ? m[1].trim() : undefined;
}

function extractHeadings(body: string): Array<{ depth: number; title: string; id: string }> {
  const headings: Array<{ depth: number; title: string; id: string }> = [];
  const seen = new Map<string, number>();
  let inFence = false;
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```") || line.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{2,4})\s+(.+)$/.exec(line);
    if (!match) continue;
    const depth = match[1].length;
    const title = match[2].replace(/\s+#+\s*$/, "").trim();
    const baseId = slugifyHeading(title) || "section";
    const count = seen.get(baseId) ?? 0;
    seen.set(baseId, count + 1);
    headings.push({ depth, title, id: count === 0 ? baseId : `${baseId}-${count}` });
  }
  return headings;
}

function stripLeadingH1(body: string, title: string): string {
  const trimmed = body.trimStart();
  const match = /^#\s+(.+)\n+/.exec(trimmed);
  if (!match) return body;
  if (match[1].trim().toLowerCase() === title.trim().toLowerCase()) {
    return trimmed.slice(match[0].length);
  }
  return body;
}

function buildExcerpt(body: string): string {
  const clean = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`~>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.slice(0, 280);
}

function readFolderMeta(dir: string): FolderMeta {
  const metaPath = join(dir, "_meta.json");
  if (!existsSync(metaPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as FolderMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function scanDocFiles(docsDir: string): string[] {
  if (!existsSync(docsDir)) return [];
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir).sort()) {
      if (entry.startsWith(".") || entry.startsWith("_")) continue;
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        walk(full);
      } else if (stat.isFile() && DOC_EXTENSIONS.has(extname(entry).toLowerCase())) {
        results.push(full);
      }
    }
  };
  walk(docsDir);
  return results;
}

function parseNumericOrder(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return fallback;
}

function isHiddenMeta(meta: Record<string, unknown>): boolean {
  return meta.draft === true || meta.private === true || meta.published === false;
}

export function formatDocMarkdown(appName: string, page: Pick<RawDocPage, "title" | "description" | "body" | "href">): string {
  const lines: string[] = [`# ${page.title}`];
  if (page.description) {
    lines.push("", `> ${page.description}`);
  }
  const cleanBody = stripLeadingH1(page.body, page.title).trim();
  if (cleanBody) {
    lines.push("", cleanBody);
  }
  lines.push("", "---", `Source: ${appName} Documentation (${page.href})`);
  return lines.join("\n").trimEnd() + "\n";
}

export function collectDocs(rootDir: string): CollectedDocs {
  const manifest = readProjectManifest(rootDir);
  const appName = manifest.name?.trim() || "App";
  const docsDir = join(rootDir, "docs");
  const files = scanDocFiles(docsDir);

  if (files.length === 0) {
    return { appName, hasDocs: false, pages: [], sections: [], searchIndex: [] };
  }

  const rootMeta = readFolderMeta(docsDir);
  const folderMetaCache = new Map<string, FolderMeta>([["", rootMeta]]);
  const getFolderMeta = (folder: string): FolderMeta => {
    if (!folderMetaCache.has(folder)) {
      folderMetaCache.set(folder, readFolderMeta(join(docsDir, folder)));
    }
    return folderMetaCache.get(folder)!;
  };

  const pages: RawDocPage[] = [];
  for (const filePath of files) {
    const source = readFileSync(filePath, "utf8");
    const { meta, body } = splitFrontmatter(source);
    if (isHiddenMeta(meta)) continue;

    const relPath = relative(docsDir, filePath).split(sep).join(posix.sep);
    const ext = extname(relPath);
    const withoutExt = relPath.slice(0, -ext.length);
    const segments = withoutExt.split("/").filter(Boolean);
    const fileName = segments[segments.length - 1] || "index";
    const folder = segments.length > 1 ? segments.slice(0, -1).join("/") : "";

    // Normalize index files: docs/index.md -> "", docs/guides/index.md -> "guides".
    const slugSegments = fileName.toLowerCase() === "index" ? segments.slice(0, -1) : segments;
    const slug = slugSegments.join("/");
    const href = slug ? `/docs/${slug}` : "/docs";
    const mdHref = slug ? `/docs/${slug}.md` : "/docs.md";

    const folderMeta = getFolderMeta(folder);
    const rawTitle =
      typeof meta.title === "string" && meta.title.trim()
        ? stripQuotes(meta.title)
        : extractFirstHeading(body) || (slug ? humanizeSlug(slugSegments[slugSegments.length - 1]!) : "Introduction");
    const description =
      typeof meta.description === "string" && meta.description.trim()
        ? stripQuotes(meta.description)
        : undefined;
    const badge =
      typeof meta.badge === "string" && meta.badge.trim() ? stripQuotes(meta.badge) : undefined;

    const sectionFromMeta =
      typeof meta.section === "string" && meta.section.trim() ? stripQuotes(meta.section) : undefined;
    const sectionId = sectionFromMeta
      ? sectionFromMeta.toLowerCase().replace(/[^a-z0-9]+/g, "-")
      : folder || "getting-started";
    const sectionTitle =
      sectionFromMeta || folderMeta.title || (folder ? humanizeSlug(folder.split("/")[0]!) : "Getting Started");

    const metaPages = Array.isArray(folderMeta.pages) ? folderMeta.pages : [];
    const metaIndex = metaPages.findIndex((p) => p === fileName || p === slug || p === withoutExt);
    const defaultOrder =
      fileName.toLowerCase() === "index" && !folder
        ? -1000
        : metaIndex >= 0
          ? metaIndex
          : 500;
    const order = parseNumericOrder(meta.order, defaultOrder);
    const sectionOrder = parseNumericOrder(
      meta.sectionorder,
      typeof folderMeta.order === "number" ? folderMeta.order : folder ? 20 : 0,
    );

    const cleanBody = stripLeadingH1(body, rawTitle);
    const headings = extractHeadings(cleanBody);
    const excerpt = description || buildExcerpt(cleanBody);
    const markdown = formatDocMarkdown(appName, { title: rawTitle, description, body: cleanBody, href });

    pages.push({
      slug,
      href,
      mdHref,
      filePath,
      relPath,
      title: rawTitle,
      description,
      sectionId,
      sectionTitle,
      sectionOrder,
      order,
      badge,
      body: cleanBody,
      markdown,
      headings,
      excerpt,
    });
  }

  if (pages.length === 0) {
    return { appName, hasDocs: false, pages: [], sections: [], searchIndex: [] };
  }

  // Group into ordered sections.
  const sectionMap = new Map<string, { id: string; title: string; order: number; pages: RawDocPage[] }>();
  for (const page of pages) {
    const existing = sectionMap.get(page.sectionId);
    if (existing) {
      existing.pages.push(page);
      existing.order = Math.min(existing.order, page.sectionOrder);
    } else {
      sectionMap.set(page.sectionId, {
        id: page.sectionId,
        title: page.sectionTitle,
        order: page.sectionOrder,
        pages: [page],
      });
    }
  }

  const orderedSections = [...sectionMap.values()].sort(
    (a, b) => a.order - b.order || a.title.localeCompare(b.title),
  );

  const orderedPages: RawDocPage[] = [];
  const sections: DocNavSection[] = orderedSections.map((sec) => {
    sec.pages.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    orderedPages.push(...sec.pages);
    const items: DocNavItem[] = sec.pages.map((p) => ({
      slug: p.slug,
      href: p.href,
      title: p.title,
      ...(p.description ? { description: p.description } : {}),
      ...(p.badge ? { badge: p.badge } : {}),
      order: p.order,
    }));
    return { id: sec.id, title: sec.title, order: sec.order, items };
  });

  const searchIndex: DocSearchEntry[] = orderedPages.map((p) => ({
    slug: p.slug,
    href: p.href,
    title: p.title,
    section: p.sectionTitle,
    description: p.description || "",
    headings: p.headings.map((h) => h.title),
    excerpt: p.excerpt,
  }));

  return { appName, hasDocs: true, pages: orderedPages, sections, searchIndex };
}

export function syncContentFlags(rootDir: string): { hasDocs: boolean; hasBlog: boolean } {
  const hasDocs = collectDocs(rootDir).hasDocs;
  const hasBlog = collectBlog(rootDir).hasBlog;
  const target = join(rootDir, "packages/disposabl-kit/content.generated.ts");
  if (existsSync(join(rootDir, "packages/disposabl-kit"))) {
    const source = [
      "// Generated by @disposabl/kit. Do not edit.",
      `export const hasDocs = ${hasDocs};`,
      `export const hasBlog = ${hasBlog};`,
      "",
    ].join("\n");
    if (!existsSync(target) || readFileSync(target, "utf8") !== source) {
      const tmp = `${target}.${process.pid}.tmp`;
      writeFileSync(tmp, source);
      renameSync(tmp, target);
    }
  }
  return { hasDocs, hasBlog };
}

/**
 * Returns every static route path for One's `routes.ts`.
 * When `docs/` is empty (or only contains draft/private files), returns `[]`
 * so zero `/docs` HTML files are built and `/docs` cleanly returns 404.
 */
export function discoverDocsPaths(rootDir: string): string[] {
  syncContentFlags(rootDir);
  const docs = collectDocs(rootDir);
  if (!docs.hasDocs) return [];
  const paths = new Set<string>(["/docs"]);
  for (const page of docs.pages) {
    paths.add(page.href);
  }
  return [...paths];
}

export function findRepoRoot(startDir = process.cwd()): string {
  let dir = resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "disposabl.json"))) return dir;
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return fileURLToPath(new URL("../../..", import.meta.url));
}

export function discoverContentPaths(
  rootDir = findRepoRoot(),
): { docsPaths: string[]; blogPaths: string[] } {
  syncContentFlags(rootDir);
  const docs = collectDocs(rootDir);
  const docsPaths = docs.hasDocs
    ? [...new Set<string>(["/docs", ...docs.pages.map((p) => p.href)])]
    : [];
  const blogPaths = discoverBlogPaths(rootDir);
  return { docsPaths, blogPaths };
}

export function resolveDocByPath(docs: CollectedDocs, pathname: string): {
  page: RawDocPage | null;
  prev: { title: string; href: string } | null;
  next: { title: string; href: string } | null;
} {
  if (!docs.hasDocs || docs.pages.length === 0) return { page: null, prev: null, next: null };
  const normalized = pathname.replace(/\/+$/, "") || "/docs";
  const slug = normalized === "/docs" ? "" : normalized.replace(/^\/docs\//, "");

  let index = docs.pages.findIndex((p) => p.slug === slug);
  if (index < 0 && slug === "") {
    index = 0;
  }
  if (index < 0) return { page: null, prev: null, next: null };

  const page = docs.pages[index]!;
  const prevPage = index > 0 ? docs.pages[index - 1]! : null;
  const nextPage = index < docs.pages.length - 1 ? docs.pages[index + 1]! : null;
  return {
    page,
    prev: prevPage ? { title: prevPage.title, href: prevPage.href } : null,
    next: nextPage ? { title: nextPage.title, href: nextPage.href } : null,
  };
}

export function formatLlmsTxt(
  appName: string,
  docs: CollectedDocs,
  openApiSpec: OpenApiSpec | null,
  blog: CollectedBlog | null = null,
): string | null {
  const hasBlog = Boolean(blog?.hasBlog);
  if (!docs.hasDocs && !openApiSpec && !hasBlog) return null;
  const lines: string[] = [
    `# ${appName}`,
    "",
    `> Documentation, articles, and machine-readable references for ${appName}.`,
    "",
  ];

  if (docs.hasDocs) {
    for (const section of docs.sections) {
      lines.push(`## ${section.title}`, "");
      for (const item of section.items) {
        const mdPath = item.slug ? `/docs/${item.slug}.md` : "/docs.md";
        const desc = item.description ? `: ${item.description}` : "";
        lines.push(`- [${item.title}](${mdPath})${desc}`);
      }
      lines.push("");
    }
  }

  if (hasBlog && blog) {
    lines.push("## Blog", "");
    lines.push(`- [Blog Index](/blog.md): All published articles and updates.`);
    for (const post of blog.posts) {
      const desc = post.description ? `: ${post.description}` : "";
      lines.push(`- [${post.title}](${post.mdHref})${desc}`);
    }
    lines.push("");
  }

  if (openApiSpec) {
    lines.push("## API Reference", "");
    lines.push(`- [Interactive OpenAPI Explorer](/openapi): Visual API reference and interactive playground.`);
    lines.push(`- [OpenAPI 3.1 Specification (JSON)](/openapi.json): Machine-readable OpenAPI 3.1.0 schema.`);
    lines.push(`- [API Reference (Markdown)](/openapi.md): Complete LLM-friendly API reference.`);
    lines.push("");
  }

  lines.push("## Optional", "");
  lines.push(`- [Full Documentation Context](/llms-full.txt): Complete single-file Markdown export for LLMs.`);
  return lines.join("\n").trimEnd() + "\n";
}

export function formatLlmsFullTxt(
  appName: string,
  docs: CollectedDocs,
  openApiSpec: OpenApiSpec | null,
  blog: CollectedBlog | null = null,
): string | null {
  const hasBlog = Boolean(blog?.hasBlog);
  if (!docs.hasDocs && !openApiSpec && !hasBlog) return null;
  const parts: string[] = [
    `# ${appName} — Complete Documentation`,
    "",
  ];

  if (docs.hasDocs) {
    for (const page of docs.pages) {
      parts.push(page.markdown.trimEnd(), "");
    }
  }

  if (hasBlog && blog) {
    for (const post of blog.posts) {
      parts.push(post.markdown.trimEnd(), "");
    }
  }

  if (openApiSpec) {
    parts.push(formatOpenApiMarkdown(openApiSpec).trimEnd(), "");
  }

  return parts.join("\n").trimEnd() + "\n";
}

export function writeStaticDocsAndOpenApi(
  rootDir: string,
  distDir = resolve(rootDir, "apps/app/dist/static"),
): { docs: CollectedDocs; blog: CollectedBlog; openApi: OpenApiSpec | null } | null {
  syncContentFlags(rootDir);
  if (!existsSync(distDir)) return null;
  const docs = collectDocs(rootDir);
  const blog = collectBlog(rootDir);
  const apiEnabled = isApiPlatformEnabled(rootDir);
  const openApi = apiEnabled ? collectOpenApiSpec(rootDir) : null;

  const write = (rel: string, content: string) => {
    const out = join(distDir, rel);
    mkdirSync(resolve(out, ".."), { recursive: true });
    writeFileSync(out, content);
  };

  if (openApi) {
    write("openapi.json", JSON.stringify(openApi, null, 2) + "\n");
    write("openapi.md", formatOpenApiMarkdown(openApi));
  }

  if (docs.hasDocs) {
    const indexPage = docs.pages.find((p) => p.slug === "") ?? docs.pages[0]!;
    write("docs.md", indexPage.markdown);
    write("docs/search-index.json", JSON.stringify(docs.searchIndex, null, 2) + "\n");
    for (const page of docs.pages) {
      if (page.slug) {
        write(`docs/${page.slug}.md`, page.markdown);
      }
    }
  }

  if (blog.hasBlog) {
    write("blog.md", formatBlogIndexMarkdown(blog));
    write(
      "blog.json",
      JSON.stringify(
        {
          appName: blog.appName,
          tags: blog.tags,
          posts: blog.posts.map(({ body: _b, markdown: _m, filePath: _f, relPath: _r, headings: _h, ...summary }) => summary),
        },
        null,
        2,
      ) + "\n",
    );
    write("blog/rss.xml", formatBlogRssXml(blog));
    for (const post of blog.posts) {
      write(`blog/${post.slug}.md`, post.markdown);
    }
  }

  const llms = formatLlmsTxt(docs.appName, docs, openApi, blog);
  if (llms) write("llms.txt", llms);
  const llmsFull = formatLlmsFullTxt(docs.appName, docs, openApi, blog);
  if (llmsFull) write("llms-full.txt", llmsFull);

  return { docs, blog, openApi };
}

export function resolveRootFromApp(): string {
  return resolve(process.cwd(), "../..");
}

export function getDocsDirPath(rootDir: string): string {
  return join(rootDir, "docs");
}

export function getDocFileName(filePath: string): string {
  return basename(filePath);
}
