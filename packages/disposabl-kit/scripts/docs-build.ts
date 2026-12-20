import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, join, posix, relative, resolve, sep } from "node:path";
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
import {
  buildExcerpt,
  extractFirstHeading,
  extractHeadings,
  findRepoRoot,
  humanizeSlug,
  isHiddenFrontmatter,
  scanMarkdownFiles,
  splitFrontmatter,
  stripLeadingH1,
  stripQuotes,
} from "./markdown-utils";
import { collectOpenApiSpec, isApiPlatformEnabled, readProjectManifest } from "./openapi-build";

export { discoverBlogPaths, findRepoRoot };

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

function readFolderMeta(dir: string): FolderMeta {
  const file = join(dir, "_meta.json");
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as FolderMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function parseOrder(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return fallback;
}

export function formatDocMarkdown(
  appName: string,
  page: Pick<RawDocPage, "title" | "description" | "body" | "href">,
): string {
  const lines = [`# ${page.title}`];
  if (page.description) lines.push("", `> ${page.description}`);
  const cleanBody = stripLeadingH1(page.body, page.title).trim();
  if (cleanBody) lines.push("", cleanBody);
  lines.push("", "---", `Source: ${appName} Documentation (${page.href})`);
  return lines.join("\n").trimEnd() + "\n";
}

export function collectDocs(rootDir: string): CollectedDocs {
  const appName = readProjectManifest(rootDir).name?.trim() || "App";
  const docsDir = join(rootDir, "docs");
  const files = scanMarkdownFiles(docsDir);
  if (files.length === 0) return { appName, hasDocs: false, pages: [], sections: [], searchIndex: [] };

  const folderMetaCache = new Map<string, FolderMeta>();
  const getFolderMeta = (folder: string) => {
    if (!folderMetaCache.has(folder)) folderMetaCache.set(folder, readFolderMeta(join(docsDir, folder)));
    return folderMetaCache.get(folder)!;
  };

  const pages: RawDocPage[] = [];
  for (const filePath of files) {
    const { meta, body } = splitFrontmatter(readFileSync(filePath, "utf8"));
    if (isHiddenFrontmatter(meta)) continue;

    const relPath = relative(docsDir, filePath).split(sep).join(posix.sep);
    const withoutExt = relPath.slice(0, -extname(relPath).length);
    const segments = withoutExt.split("/").filter(Boolean);
    const fileName = segments[segments.length - 1] || "index";
    const folder = segments.length > 1 ? segments.slice(0, -1).join("/") : "";
    const slugSegments = fileName.toLowerCase() === "index" ? segments.slice(0, -1) : segments;
    const slug = slugSegments.join("/");
    const href = slug ? `/docs/${slug}` : "/docs";
    const mdHref = slug ? `/docs/${slug}.md` : "/docs.md";

    const folderMeta = getFolderMeta(folder);
    const title =
      typeof meta.title === "string" && meta.title.trim()
        ? stripQuotes(meta.title)
        : extractFirstHeading(body) || (slug ? humanizeSlug(slugSegments[slugSegments.length - 1]!) : "Introduction");
    const description = typeof meta.description === "string" && meta.description.trim() ? stripQuotes(meta.description) : undefined;
    const badge = typeof meta.badge === "string" && meta.badge.trim() ? stripQuotes(meta.badge) : undefined;
    const sectionFromMeta = typeof meta.section === "string" && meta.section.trim() ? stripQuotes(meta.section) : undefined;
    const sectionId = sectionFromMeta ? sectionFromMeta.toLowerCase().replace(/[^a-z0-9]+/g, "-") : folder || "getting-started";
    const sectionTitle = sectionFromMeta || folderMeta.title || (folder ? humanizeSlug(folder.split("/")[0]!) : "Getting Started");

    const metaPages = Array.isArray(folderMeta.pages) ? folderMeta.pages : [];
    const metaIndex = metaPages.findIndex((p) => p === fileName || p === slug || p === withoutExt);
    const order = parseOrder(meta.order, fileName.toLowerCase() === "index" && !folder ? -1000 : metaIndex >= 0 ? metaIndex : 500);
    const sectionOrder = parseOrder(meta.sectionorder, typeof folderMeta.order === "number" ? folderMeta.order : folder ? 20 : 0);

    const cleanBody = stripLeadingH1(body, title);
    pages.push({
      slug,
      href,
      mdHref,
      filePath,
      relPath,
      title,
      description,
      sectionId,
      sectionTitle,
      sectionOrder,
      order,
      badge,
      body: cleanBody,
      markdown: formatDocMarkdown(appName, { title, description, body: cleanBody, href }),
      headings: extractHeadings(cleanBody),
      excerpt: description || buildExcerpt(cleanBody),
    });
  }

  if (pages.length === 0) return { appName, hasDocs: false, pages: [], sections: [], searchIndex: [] };

  const sectionMap = new Map<string, { id: string; title: string; order: number; pages: RawDocPage[] }>();
  for (const page of pages) {
    const existing = sectionMap.get(page.sectionId);
    if (existing) {
      existing.pages.push(page);
      existing.order = Math.min(existing.order, page.sectionOrder);
    } else {
      sectionMap.set(page.sectionId, { id: page.sectionId, title: page.sectionTitle, order: page.sectionOrder, pages: [page] });
    }
  }

  const orderedPages: RawDocPage[] = [];
  const sections: DocNavSection[] = [...sectionMap.values()]
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
    .map((sec) => {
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
    const source = `// Generated by @disposabl/kit. Do not edit.\nexport const hasDocs = ${hasDocs};\nexport const hasBlog = ${hasBlog};\n`;
    if (!existsSync(target) || readFileSync(target, "utf8") !== source) {
      const tmp = `${target}.${process.pid}.tmp`;
      writeFileSync(tmp, source);
      renameSync(tmp, target);
    }
  }
  return { hasDocs, hasBlog };
}

export function discoverDocsPaths(rootDir: string): string[] {
  syncContentFlags(rootDir);
  const docs = collectDocs(rootDir);
  return docs.hasDocs ? [...new Set<string>(["/docs", ...docs.pages.map((p) => p.href)])] : [];
}

export function discoverContentPaths(rootDir = findRepoRoot()): { docsPaths: string[]; blogPaths: string[] } {
  return { docsPaths: discoverDocsPaths(rootDir), blogPaths: discoverBlogPaths(rootDir) };
}

export function resolveDocByPath(docs: CollectedDocs, pathname: string) {
  if (!docs.hasDocs || docs.pages.length === 0) return { page: null, prev: null, next: null };
  const normalized = pathname.replace(/\/+$/, "") || "/docs";
  const slug = normalized === "/docs" ? "" : normalized.replace(/^\/docs\//, "");
  let index = docs.pages.findIndex((p) => p.slug === slug);
  if (index < 0 && slug === "") index = 0;
  if (index < 0) return { page: null, prev: null, next: null };
  const prevPage = index > 0 ? docs.pages[index - 1]! : null;
  const nextPage = index < docs.pages.length - 1 ? docs.pages[index + 1]! : null;
  return {
    page: docs.pages[index]!,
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
  const lines = [`# ${appName}`, "", `> Documentation, articles, and machine-readable references for ${appName}.`, ""];

  if (docs.hasDocs) {
    for (const section of docs.sections) {
      lines.push(`## ${section.title}`, "");
      for (const item of section.items) {
        const mdPath = item.slug ? `/docs/${item.slug}.md` : "/docs.md";
        lines.push(`- [${item.title}](${mdPath})${item.description ? `: ${item.description}` : ""}`);
      }
      lines.push("");
    }
  }
  if (hasBlog && blog) {
    lines.push("## Blog", "", "- [Blog Index](/blog.md): All published articles and updates.");
    for (const post of blog.posts) {
      lines.push(`- [${post.title}](${post.mdHref})${post.description ? `: ${post.description}` : ""}`);
    }
    lines.push("");
  }
  if (openApiSpec) {
    lines.push(
      "## API Reference",
      "",
      "- [Interactive OpenAPI Explorer](/openapi): Visual API reference and interactive playground.",
      "- [OpenAPI 3.1 Specification (JSON)](/openapi.json): Machine-readable OpenAPI 3.1.0 schema.",
      "- [API Reference (Markdown)](/openapi.md): Complete LLM-friendly API reference.",
      "",
    );
  }
  lines.push("## Optional", "", "- [Full Documentation Context](/llms-full.txt): Complete single-file Markdown export for LLMs.");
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
  const parts = [`# ${appName} — Complete Documentation`, ""];
  if (docs.hasDocs) for (const page of docs.pages) parts.push(page.markdown.trimEnd(), "");
  if (hasBlog && blog) for (const post of blog.posts) parts.push(post.markdown.trimEnd(), "");
  if (openApiSpec) parts.push(formatOpenApiMarkdown(openApiSpec).trimEnd(), "");
  return parts.join("\n").trimEnd() + "\n";
}

export function writeStaticDocsAndOpenApi(
  rootDir: string,
  distDir = resolve(rootDir, "apps/app/dist/static"),
) {
  syncContentFlags(rootDir);
  if (!existsSync(distDir)) return null;
  const docs = collectDocs(rootDir);
  const blog = collectBlog(rootDir);
  const openApi = isApiPlatformEnabled(rootDir) ? collectOpenApiSpec(rootDir) : null;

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
    for (const page of docs.pages) if (page.slug) write(`docs/${page.slug}.md`, page.markdown);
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
    for (const post of blog.posts) write(`blog/${post.slug}.md`, post.markdown);
  }

  const llms = formatLlmsTxt(docs.appName, docs, openApi, blog);
  if (llms) write("llms.txt", llms);
  const llmsFull = formatLlmsFullTxt(docs.appName, docs, openApi, blog);
  if (llmsFull) write("llms-full.txt", llmsFull);

  return { docs, blog, openApi };
}
