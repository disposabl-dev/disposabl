import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, posix, relative, sep } from "node:path";
import type { BlogPostSummary } from "../client/blog/types";
import { readProjectManifest } from "./openapi-build";

export interface RawBlogPost extends BlogPostSummary {
  filePath: string;
  relPath: string;
  body: string;
  markdown: string;
  headings: Array<{ depth: number; title: string; id: string }>;
}

export interface CollectedBlog {
  appName: string;
  hasBlog: boolean;
  posts: RawBlogPost[];
  tags: string[];
}

const BLOG_EXTENSIONS = new Set([".md", ".mdx"]);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function stripQuotes(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
}

function humanizeSlug(slug: string): string {
  return slug
    .split(/[-_/]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatIsoDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  const monthIdx = Number(m[2]) - 1;
  const month = MONTHS[monthIdx];
  if (!month) return value;
  return `${month} ${Number(m[3])}, ${m[1]}`;
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function splitFrontmatter(source: string): { meta: Record<string, unknown>; body: string } {
  const text = source.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { meta: {}, body: text };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { meta: {}, body: text };
  const meta: Record<string, unknown> = {};
  try {
    const parsed = Bun.YAML.parse(text.slice(4, end));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        meta[k.trim().toLowerCase()] = v instanceof Date ? v.toISOString().slice(0, 10) : v;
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

function stripLeadingH1(body: string, title: string): string {
  const trimmed = body.trimStart();
  const match = /^#\s+(.+)\n+/.exec(trimmed);
  if (!match) return body;
  if (match[1].trim().toLowerCase() === title.trim().toLowerCase()) {
    return trimmed.slice(match[0].length);
  }
  return body;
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
  return clean.slice(0, 220);
}

function estimateReadingTime(body: string): string {
  const words = body
    .replace(/```[\s\S]*?```/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const minutes = Math.max(1, Math.ceil(words / 220));
  return `${minutes} min read`;
}

function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((item) => stripQuotes(String(item))).filter(Boolean))];
  }
  if (typeof raw === "string") {
    return [
      ...new Set(
        raw
          .split(/[,|]+/)
          .map((item) => stripQuotes(item))
          .filter(Boolean),
      ),
    ];
  }
  return [];
}

function scanBlogFiles(blogDir: string): string[] {
  if (!existsSync(blogDir)) return [];
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir).sort()) {
      if (entry.startsWith(".") || entry.startsWith("_")) continue;
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile() && BLOG_EXTENSIONS.has(extname(entry).toLowerCase())) results.push(full);
    }
  };
  walk(blogDir);
  return results;
}

function isHiddenMeta(meta: Record<string, unknown>): boolean {
  return meta.draft === true || meta.private === true || meta.published === false;
}

export function formatBlogPostMarkdown(appName: string, post: Pick<RawBlogPost, "title" | "description" | "date" | "author" | "tags" | "body" | "href">): string {
  const lines: string[] = [`# ${post.title}`];
  const metaParts: string[] = [];
  if (post.date) metaParts.push(post.date);
  if (post.author) metaParts.push(`By ${post.author}`);
  if (post.tags.length > 0) metaParts.push(`Tags: ${post.tags.join(", ")}`);
  if (metaParts.length > 0) lines.push("", `*${metaParts.join(" · ")}*`);
  if (post.description) lines.push("", `> ${post.description}`);
  const cleanBody = stripLeadingH1(post.body, post.title).trim();
  if (cleanBody) lines.push("", cleanBody);
  lines.push("", "---", `Source: ${appName} Blog (${post.href})`);
  return lines.join("\n").trimEnd() + "\n";
}

export function formatBlogIndexMarkdown(blog: CollectedBlog): string {
  const lines: string[] = [`# ${blog.appName} Blog`, ""];
  for (const post of blog.posts) {
    lines.push(`- [${post.title}](${post.mdHref}) (${post.dateLabel}) — ${post.description}`);
  }
  return lines.join("\n").trimEnd() + "\n";
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function formatBlogRssXml(blog: CollectedBlog, siteUrl = ""): string {
  const base = siteUrl.replace(/\/+$/, "");
  const items = blog.posts
    .map((post) => {
      const link = `${base}${post.href}`;
      const pubDate = /^\d{4}-\d{2}-\d{2}$/.test(post.date)
        ? new Date(`${post.date}T00:00:00Z`).toUTCString()
        : new Date().toUTCString();
      return [
        "    <item>",
        `      <title>${escapeXml(post.title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
        `      <pubDate>${pubDate}</pubDate>`,
        `      <description>${escapeXml(post.description)}</description>`,
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    "  <channel>",
    `    <title>${escapeXml(blog.appName)} Blog</title>`,
    `    <link>${escapeXml(`${base}/blog`)}</link>`,
    `    <description>${escapeXml(`Articles and updates from ${blog.appName}.`)}</description>`,
    items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

export function collectBlog(rootDir: string): CollectedBlog {
  const manifest = readProjectManifest(rootDir);
  const appName = manifest.name?.trim() || "App";
  const blogDir = join(rootDir, "blog");
  const files = scanBlogFiles(blogDir);

  if (files.length === 0) {
    return { appName, hasBlog: false, posts: [], tags: [] };
  }

  const posts: RawBlogPost[] = [];
  const tagSet = new Set<string>();

  for (const filePath of files) {
    const source = readFileSync(filePath, "utf8");
    const { meta, body } = splitFrontmatter(source);
    if (isHiddenMeta(meta)) continue;

    const relPath = relative(blogDir, filePath).split(sep).join(posix.sep);
    const ext = extname(relPath);
    const withoutExt = relPath.slice(0, -ext.length);
    const segments = withoutExt.split("/").filter(Boolean);
    const rawFile = segments[segments.length - 1] || "post";
    const datePrefix = /^(\d{4}-\d{2}-\d{2})[-_]+(.+)$/.exec(rawFile);
    const slugLeaf = datePrefix ? datePrefix[2]! : rawFile;
    const slugSegments =
      slugLeaf.toLowerCase() === "index" && segments.length > 1
        ? segments.slice(0, -1)
        : [...segments.slice(0, -1), slugLeaf];
    const slug = slugSegments.join("/");
    if (!slug) continue;

    const stat = statSync(filePath);
    const rawDate =
      typeof meta.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(meta.date.trim())
        ? meta.date.trim().slice(0, 10)
        : datePrefix
          ? datePrefix[1]!
          : stat.mtime.toISOString().slice(0, 10);

    const title =
      typeof meta.title === "string" && meta.title.trim()
        ? stripQuotes(meta.title)
        : extractFirstHeading(body) || humanizeSlug(slugLeaf);
    const description =
      typeof meta.description === "string" && meta.description.trim()
        ? stripQuotes(meta.description)
        : typeof meta.summary === "string" && meta.summary.trim()
          ? stripQuotes(meta.summary)
          : buildExcerpt(body);
    const author =
      typeof meta.author === "string" && meta.author.trim() ? stripQuotes(meta.author) : undefined;
    const authorRole =
      typeof meta.authorrole === "string" && meta.authorrole.trim()
        ? stripQuotes(meta.authorrole)
        : undefined;
    const cover =
      typeof meta.cover === "string" && meta.cover.trim()
        ? stripQuotes(meta.cover)
        : typeof meta.image === "string" && meta.image.trim()
          ? stripQuotes(meta.image)
          : undefined;
    const tags = parseTags(meta.tags ?? meta.tag);
    for (const tag of tags) tagSet.add(tag);

    const cleanBody = stripLeadingH1(body, title);
    const href = `/blog/${slug}`;
    const mdHref = `/blog/${slug}.md`;
    const markdown = formatBlogPostMarkdown(appName, {
      title,
      description,
      date: rawDate,
      author,
      tags,
      body: cleanBody,
      href,
    });

    posts.push({
      slug,
      href,
      mdHref,
      filePath,
      relPath,
      title,
      description,
      date: rawDate,
      dateLabel: formatIsoDate(rawDate),
      ...(author ? { author } : {}),
      ...(authorRole ? { authorRole } : {}),
      tags,
      readingTime: estimateReadingTime(cleanBody),
      ...(cover ? { cover } : {}),
      ...(meta.featured === true ? { featured: true } : {}),
      body: cleanBody,
      markdown,
      headings: extractHeadings(cleanBody),
    });
  }

  if (posts.length === 0) {
    return { appName, hasBlog: false, posts: [], tags: [] };
  }

  posts.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));

  return {
    appName,
    hasBlog: true,
    posts,
    tags: [...tagSet].sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * Returns every static blog route path for One's `routes.ts`.
 * Returns `[]` when `blog/` has no published `.md` files so `/blog` returns 404.
 */
export function discoverBlogPaths(rootDir: string): string[] {
  const blog = collectBlog(rootDir);
  if (!blog.hasBlog) return [];
  return ["/blog", ...blog.posts.map((post) => post.href)];
}

export function resolveBlogByPath(blog: CollectedBlog, pathname: string): {
  isIndex: boolean;
  post: RawBlogPost | null;
  prev: { title: string; href: string } | null;
  next: { title: string; href: string } | null;
} {
  if (!blog.hasBlog) return { isIndex: false, post: null, prev: null, next: null };
  const normalized = pathname.replace(/\/+$/, "") || "/blog";
  if (normalized === "/blog") {
    return { isIndex: true, post: null, prev: null, next: null };
  }
  const slug = normalized.replace(/^\/blog\//, "");
  const index = blog.posts.findIndex((p) => p.slug === slug);
  if (index < 0) return { isIndex: false, post: null, prev: null, next: null };
  const post = blog.posts[index]!;
  const prevPost = index < blog.posts.length - 1 ? blog.posts[index + 1]! : null;
  const nextPost = index > 0 ? blog.posts[index - 1]! : null;
  return {
    isIndex: false,
    post,
    prev: prevPost ? { title: prevPost.title, href: prevPost.href } : null,
    next: nextPost ? { title: nextPost.title, href: nextPost.href } : null,
  };
}
