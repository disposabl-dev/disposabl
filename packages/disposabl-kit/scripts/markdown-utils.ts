import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MD_EXTENSIONS = new Set([".md", ".mdx"]);

export function stripQuotes(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
}

export function humanizeSlug(segment: string): string {
  return segment
    .replace(/^\d+[-_]+/, "")
    .split(/[-_/]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

export function splitFrontmatter(source: string): { meta: Record<string, unknown>; body: string } {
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

export function isHiddenFrontmatter(meta: Record<string, unknown>): boolean {
  return meta.draft === true || meta.private === true || meta.published === false;
}

export function extractFirstHeading(body: string): string | undefined {
  return /^#\s+(.+)$/m.exec(body)?.[1].trim();
}

export function stripLeadingH1(body: string, title: string): string {
  const trimmed = body.trimStart();
  const match = /^#\s+(.+)\n+/.exec(trimmed);
  if (!match) return body;
  return match[1].trim().toLowerCase() === title.trim().toLowerCase()
    ? trimmed.slice(match[0].length)
    : body;
}

export function extractHeadings(body: string): Array<{ depth: number; title: string; id: string }> {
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
    const title = match[2].replace(/\s+#+\s*$/, "").trim();
    const baseId = slugifyHeading(title) || "section";
    const count = seen.get(baseId) ?? 0;
    seen.set(baseId, count + 1);
    headings.push({ depth: match[1].length, title, id: count === 0 ? baseId : `${baseId}-${count}` });
  }
  return headings;
}

export function buildExcerpt(body: string, maxLen = 260): string {
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`~>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function scanMarkdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur).sort()) {
      if (entry.startsWith(".") || entry.startsWith("_")) continue;
      const full = join(cur, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile() && MD_EXTENSIONS.has(extname(entry).toLowerCase())) results.push(full);
    }
  };
  walk(dir);
  return results;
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
