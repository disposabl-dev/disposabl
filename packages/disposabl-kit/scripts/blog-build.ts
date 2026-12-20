import { readFileSync, statSync } from "node:fs";
import { extname, join, posix, relative, sep } from "node:path";
import type { BlogPostSummary } from "../client/blog/types";
import {
  buildExcerpt,
  extractFirstHeading,
  extractHeadings,
  humanizeSlug,
  isHiddenFrontmatter,
  scanMarkdownFiles,
  splitFrontmatter,
  stripLeadingH1,
  stripQuotes,
} from "./markdown-utils";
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function formatIsoDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}, ${m[1]}` : value;
}

function estimateReadingTime(body: string): string {
  const words = body.replace(/```[\s\S]*?```/g, " ").trim().split(/\s+/).filter(Boolean).length;
  return `${Math.max(1, Math.ceil(words / 220))} min read`;
}

function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) return [...new Set(raw.map((item) => stripQuotes(String(item))).filter(Boolean))];
  if (typeof raw === "string") return [...new Set(raw.split(/[,|]+/).map(stripQuotes).filter(Boolean))];
  return [];
}

export function formatBlogPostMarkdown(
  appName: string,
  post: Pick<RawBlogPost, "title" | "description" | "date" | "author" | "tags" | "body" | "href">,
): string {
  const lines = [`# ${post.title}`];
  const meta = [post.date, post.author ? `By ${post.author}` : "", post.tags.length ? `Tags: ${post.tags.join(", ")}` : ""].filter(Boolean);
  if (meta.length) lines.push("", `*${meta.join(" · ")}*`);
  if (post.description) lines.push("", `> ${post.description}`);
  const cleanBody = stripLeadingH1(post.body, post.title).trim();
  if (cleanBody) lines.push("", cleanBody);
  lines.push("", "---", `Source: ${appName} Blog (${post.href})`);
  return lines.join("\n").trimEnd() + "\n";
}

export function formatBlogIndexMarkdown(blog: CollectedBlog): string {
  const lines = [`# ${blog.appName} Blog`, ""];
  for (const post of blog.posts) {
    lines.push(`- [${post.title}](${post.mdHref}) (${post.dateLabel}) — ${post.description}`);
  }
  return lines.join("\n").trimEnd() + "\n";
}

const escapeXml = (v: string) =>
  v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

export function formatBlogRssXml(blog: CollectedBlog, siteUrl = ""): string {
  const base = siteUrl.replace(/\/+$/, "");
  const items = blog.posts
    .map((post) => {
      const link = `${base}${post.href}`;
      const pubDate = /^\d{4}-\d{2}-\d{2}$/.test(post.date) ? new Date(`${post.date}T00:00:00Z`).toUTCString() : new Date().toUTCString();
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
  const appName = readProjectManifest(rootDir).name?.trim() || "App";
  const blogDir = join(rootDir, "blog");
  const files = scanMarkdownFiles(blogDir);
  if (files.length === 0) return { appName, hasBlog: false, posts: [], tags: [] };

  const posts: RawBlogPost[] = [];
  const tagSet = new Set<string>();

  for (const filePath of files) {
    const { meta, body } = splitFrontmatter(readFileSync(filePath, "utf8"));
    if (isHiddenFrontmatter(meta)) continue;

    const relPath = relative(blogDir, filePath).split(sep).join(posix.sep);
    const segments = relPath.slice(0, -extname(relPath).length).split("/").filter(Boolean);
    const rawFile = segments[segments.length - 1] || "post";
    const datePrefix = /^(\d{4}-\d{2}-\d{2})[-_]+(.+)$/.exec(rawFile);
    const slugLeaf = datePrefix ? datePrefix[2]! : rawFile;
    const slug = (
      slugLeaf.toLowerCase() === "index" && segments.length > 1
        ? segments.slice(0, -1)
        : [...segments.slice(0, -1), slugLeaf]
    ).join("/");
    if (!slug) continue;

    const date =
      typeof meta.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(meta.date.trim())
        ? meta.date.trim().slice(0, 10)
        : datePrefix
          ? datePrefix[1]!
          : statSync(filePath).mtime.toISOString().slice(0, 10);

    const title = typeof meta.title === "string" && meta.title.trim() ? stripQuotes(meta.title) : extractFirstHeading(body) || humanizeSlug(slugLeaf);
    const cleanBody = stripLeadingH1(body, title);
    const description =
      typeof meta.description === "string" && meta.description.trim()
        ? stripQuotes(meta.description)
        : typeof meta.summary === "string" && meta.summary.trim()
          ? stripQuotes(meta.summary)
          : buildExcerpt(cleanBody, 220);
    const author = typeof meta.author === "string" && meta.author.trim() ? stripQuotes(meta.author) : undefined;
    const authorRole = typeof meta.authorrole === "string" && meta.authorrole.trim() ? stripQuotes(meta.authorrole) : undefined;
    const cover =
      typeof meta.cover === "string" && meta.cover.trim()
        ? stripQuotes(meta.cover)
        : typeof meta.image === "string" && meta.image.trim()
          ? stripQuotes(meta.image)
          : undefined;
    const tags = parseTags(meta.tags ?? meta.tag);
    for (const tag of tags) tagSet.add(tag);

    const href = `/blog/${slug}`;
    posts.push({
      slug,
      href,
      mdHref: `/blog/${slug}.md`,
      filePath,
      relPath,
      title,
      description,
      date,
      dateLabel: formatIsoDate(date),
      ...(author ? { author } : {}),
      ...(authorRole ? { authorRole } : {}),
      tags,
      readingTime: estimateReadingTime(cleanBody),
      ...(cover ? { cover } : {}),
      ...(meta.featured === true ? { featured: true } : {}),
      body: cleanBody,
      markdown: formatBlogPostMarkdown(appName, { title, description, date, author, tags, body: cleanBody, href }),
      headings: extractHeadings(cleanBody),
    });
  }

  if (posts.length === 0) return { appName, hasBlog: false, posts: [], tags: [] };
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  return { appName, hasBlog: true, posts, tags: [...tagSet].sort((a, b) => a.localeCompare(b)) };
}

export function discoverBlogPaths(rootDir: string): string[] {
  const blog = collectBlog(rootDir);
  return blog.hasBlog ? ["/blog", ...blog.posts.map((post) => post.href)] : [];
}

export function resolveBlogByPath(blog: CollectedBlog, pathname: string) {
  if (!blog.hasBlog) return { isIndex: false, post: null, prev: null, next: null };
  const normalized = pathname.replace(/\/+$/, "") || "/blog";
  if (normalized === "/blog") return { isIndex: true, post: null, prev: null, next: null };
  const slug = normalized.replace(/^\/blog\//, "");
  const index = blog.posts.findIndex((p) => p.slug === slug);
  if (index < 0) return { isIndex: false, post: null, prev: null, next: null };
  const prevPost = index < blog.posts.length - 1 ? blog.posts[index + 1]! : null;
  const nextPost = index > 0 ? blog.posts[index - 1]! : null;
  return {
    isIndex: false,
    post: blog.posts[index]!,
    prev: prevPost ? { title: prevPost.title, href: prevPost.href } : null,
    next: nextPost ? { title: nextPost.title, href: nextPost.href } : null,
  };
}
