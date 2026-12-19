import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CHANGELOG_PLATFORMS,
  DEVELOPER_PLATFORMS,
  formatChangelogDayMd,
  formatChangelogMd,
  formatFullChangelogDayMd,
  formatFullChangelogMd,
  normalizeChangelogPlatform,
  platformLabel,
} from "../client/changelog/helpers";
import type {
  ChangelogDay,
  ChangelogDocument,
  ChangelogEntry,
  ChangelogPlatform,
  FullChangelogCommit,
  FullChangelogDay,
  FullChangelogDocument,
} from "../client/changelog/types";

export { CHANGELOG_PLATFORMS, normalizeChangelogPlatform, platformLabel };

const IGNORED = new Set(["readme.md", "template.md"]);
const ORDER = new Map<ChangelogPlatform, number>(CHANGELOG_PLATFORMS.map((id, i) => [id, i]));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const MONTH_INDEX = new Map<string, number>(
  MONTHS.flatMap((m, i) => [
    [m.toLowerCase(), i + 1],
    [["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"][i]!, i + 1],
  ]),
);
const COMMIT_TYPES = ["feat", "fix", "perf", "refactor", "docs", "build", "ci", "test", "chore", "other"];

export interface RawChangelogEntry {
  date: string;
  title: string;
  summary?: string;
  bullets: string[];
  platforms: ChangelogPlatform[];
  order?: number;
}

export const isDeveloperPlatform = (p: ChangelogPlatform) => DEVELOPER_PLATFORMS.has(p);

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function formatIsoDate(value: string): string {
  if (!isValidIsoDate(value)) return value;
  const [y, m, d] = value.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

const stripQuotes = (v: string) => v.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
const sortPlatforms = (list: readonly ChangelogPlatform[]) =>
  [...new Set(list)].sort((a, b) => (ORDER.get(a) ?? 999) - (ORDER.get(b) ?? 999));

const parsePlatformList = (raw: string): ChangelogPlatform[] =>
  sortPlatforms(
    raw
      .replace(/^\[|\]$/g, "")
      .split(/[,·|/]+/)
      .map((s) => normalizeChangelogPlatform(stripQuotes(s)))
      .filter((p): p is ChangelogPlatform => p !== null),
  );

function parseDateHeading(raw: string): string | null {
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw)?.[1];
  if (iso && isValidIsoDate(iso)) return iso;
  const m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\b/.exec(raw.trim());
  const month = m ? MONTH_INDEX.get(m[1].toLowerCase()) : undefined;
  if (!m || !month) return null;
  const candidate = `${m[3]}-${String(month).padStart(2, "0")}-${String(Number(m[2])).padStart(2, "0")}`;
  return isValidIsoDate(candidate) ? candidate : null;
}

function splitFrontmatter(source: string): { meta: Record<string, string | string[]>; body: string } {
  const text = source.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { meta: {}, body: text };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { meta: {}, body: text };
  const meta: Record<string, string | string[]> = {};
  try {
    const parsed = Bun.YAML.parse(text.slice(4, end));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        const key = k.trim().toLowerCase();
        if (Array.isArray(v)) meta[key] = v.map((item) => stripQuotes(String(item)));
        else if (v instanceof Date) meta[key] = v.toISOString().slice(0, 10);
        else if (v != null) meta[key] = stripQuotes(String(v));
      }
    }
  } catch { /* ignore malformed frontmatter */ }
  const rest = text.slice(end + 4);
  return { meta, body: rest.startsWith("\n") ? rest.slice(1) : rest };
}

type Draft = { date: string; title: string; platforms: ChangelogPlatform[]; paragraphs: string[]; bullets: string[] };

function finalizeDrafts(drafts: Draft[], fallback: ChangelogPlatform[], startOrder: number): RawChangelogEntry[] {
  let order = startOrder;
  return drafts.flatMap((d) => {
    const summary = d.paragraphs.join(" ").trim() || undefined;
    if (!summary && !d.bullets.length) return [];
    return [{ date: d.date, title: d.title, summary, bullets: d.bullets, platforms: sortPlatforms(d.platforms.length ? d.platforms : fallback), order: order++ }];
  });
}

function pushContentLine(cur: Draft, line: string) {
  const bullet = /^[-*+]\s+(.+)$/.exec(line)?.[1].trim();
  if (bullet) cur.bullets.push(bullet);
  else if (cur.bullets.length === 0) cur.paragraphs.push(line);
  else cur.bullets.push(line);
}

export function parseRootChangelog(
  source: string,
  options: { defaultPlatforms?: readonly ChangelogPlatform[]; startOrder?: number } = {},
): RawChangelogEntry[] {
  const text = source.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  const fallback: ChangelogPlatform[] = options.defaultPlatforms?.length === 1 ? [...options.defaultPlatforms] : ["general"];
  const drafts: Draft[] = [];
  let date: string | null = null;
  let cur: Draft | null = null;

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || /^#\s+/.test(line)) continue;
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      const parsed = parseDateHeading(h2[1]);
      if (parsed) { date = parsed; cur = null; }
      continue;
    }
    if (!date) continue;
    const h3 = /^#{3,4}\s+(.+)$/.exec(line);
    if (h3) {
      const clean = h3[1].trim().replace(/\s*\([^)]*\)\s*$/, "").trim();
      const plat = normalizeChangelogPlatform(clean);
      cur = { date, title: plat ? "" : clean, platforms: plat ? [plat] : [], paragraphs: [], bullets: [] };
      drafts.push(cur);
      continue;
    }
    const platLine = /^platforms?\s*:\s*(.+)$/i.exec(line.replace(/^[_*]+|[_*]+$/g, "").trim());
    if (platLine && cur && !cur.paragraphs.length && !cur.bullets.length) {
      const parsed = parsePlatformList(platLine[1].replace(/^[_*]+|[_*]+$/g, ""));
      if (parsed.length) { cur.platforms = parsed; continue; }
    }
    if (!cur) { cur = { date, title: "", platforms: [], paragraphs: [], bullets: [] }; drafts.push(cur); }
    pushContentLine(cur, line);
  }
  return finalizeDrafts(drafts, fallback, options.startOrder ?? 0);
}

export function parseChangelogFragment(
  source: string,
  ctx: { filename: string; fallbackDate: string; defaultPlatforms?: readonly ChangelogPlatform[]; order?: number },
): RawChangelogEntry[] {
  const { meta, body } = splitFrontmatter(source);
  const dMeta = typeof meta.date === "string" ? meta.date.trim() : "";
  const dFile = /^(\d{4}-\d{2}-\d{2})/.exec(ctx.filename)?.[1] ?? "";
  const date = isValidIsoDate(dMeta) ? dMeta : isValidIsoDate(dFile) ? dFile : ctx.fallbackDate;
  const fmTitle = typeof meta.title === "string" ? meta.title.trim() : "";
  const rawP = meta.platforms ?? meta.platform;
  const fmPlatforms = parsePlatformList(Array.isArray(rawP) ? rawP.join(",") : typeof rawP === "string" ? rawP : "");
  const fallback: ChangelogPlatform[] = fmPlatforms.length
    ? fmPlatforms
    : ctx.defaultPlatforms?.length === 1
      ? [...ctx.defaultPlatforms]
      : ["general"];

  const drafts: Draft[] = [];
  let cur: Draft | null = null;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("<!--")) continue;
    const h = /^#{1,4}\s+(.+)$/.exec(line);
    if (h) {
      const clean = h[1].trim().replace(/\s*\([^)]*\)\s*$/, "").trim();
      const plat = normalizeChangelogPlatform(clean);
      const prevPlatforms: ChangelogPlatform[] = cur ? cur.platforms : [];
      cur = { date, title: plat ? fmTitle : clean, platforms: plat ? [plat] : prevPlatforms, paragraphs: [], bullets: [] };
      drafts.push(cur);
      continue;
    }
    if (!cur) { cur = { date, title: fmTitle, platforms: [], paragraphs: [], bullets: [] }; drafts.push(cur); }
    pushContentLine(cur, line);
  }
  return finalizeDrafts(drafts, fallback, ctx.order ?? 0);
}

const isTechnical = (platforms: readonly ChangelogPlatform[]) =>
  platforms.length > 0 && platforms.every((p) => DEVELOPER_PLATFORMS.has(p));

function mergeEntries(entries: readonly RawChangelogEntry[]): ChangelogEntry[] {
  const merged: ChangelogEntry[] = [];
  for (const raw of entries) {
    const title = raw.title.trim();
    const summary = raw.summary?.trim() || undefined;
    const bullets = raw.bullets.map((b) => b.trim()).filter(Boolean);
    const platforms = sortPlatforms(raw.platforms.length ? raw.platforms : ["general"]);
    if (!summary && !bullets.length) continue;

    const sameContent = merged.find(
      (e) => e.title === title && (e.summary ?? "") === (summary ?? "") && e.bullets.length === bullets.length && e.bullets.every((b, i) => b.toLowerCase() === bullets[i]?.toLowerCase()),
    );
    if (sameContent) {
      sameContent.platforms = sortPlatforms([...sameContent.platforms, ...platforms]);
      sameContent.technical = isTechnical(sameContent.platforms);
      continue;
    }
    const sameBucket = title
      ? merged.find((e) => e.title === title && e.platforms.length === platforms.length && e.platforms.every((p, i) => p === platforms[i]))
      : undefined;
    if (sameBucket) {
      if (!sameBucket.summary && summary) sameBucket.summary = summary;
      const seen = new Set(sameBucket.bullets.map((b) => b.toLowerCase()));
      for (const b of bullets) if (!seen.has(b.toLowerCase())) { seen.add(b.toLowerCase()); sameBucket.bullets.push(b); }
      continue;
    }
    merged.push({ title, ...(summary ? { summary } : {}), bullets, platforms, technical: isTechnical(platforms) });
  }
  return merged;
}

function groupByDate(rawEntries: readonly RawChangelogEntry[]): Map<string, RawChangelogEntry[]> {
  const map = new Map<string, RawChangelogEntry[]>();
  for (const e of [...rawEntries].sort((a, b) => b.date.localeCompare(a.date) || (a.order ?? 0) - (b.order ?? 0))) {
    if (!isValidIsoDate(e.date)) continue;
    const list = map.get(e.date) ?? [];
    list.push(e);
    map.set(e.date, list);
  }
  return map;
}

export function buildChangelogDocument(rawEntries: readonly RawChangelogEntry[], options: { appName?: string } = {}): ChangelogDocument {
  const appName = options.appName?.trim() || "App";
  const byDate = groupByDate(rawEntries);
  const allPlatforms = new Set<ChangelogPlatform>();
  const days: ChangelogDay[] = [];
  let totalEntries = 0;

  for (const date of [...byDate.keys()].sort((a, b) => b.localeCompare(a))) {
    const entries = mergeEntries(byDate.get(date)!);
    if (!entries.length) continue;
    const dayPlatforms = sortPlatforms(entries.flatMap((e) => e.platforms).filter((p) => p !== "general"));
    for (const p of dayPlatforms) allPlatforms.add(p);
    days.push({ date, label: formatIsoDate(date), entries, platforms: dayPlatforms });
    totalEntries += entries.length;
  }

  return {
    appName,
    platforms: sortPlatforms([...allPlatforms]).map((platform) => ({
      platform,
      label: platformLabel(platform),
      technical: isDeveloperPlatform(platform),
    })),
    days,
    totalEntries,
  };
}

export function collectGitCommits(rootDir: string, maxCommits = 300): FullChangelogCommit[] {
  if (!existsSync(join(rootDir, ".git"))) return [];
  try {
    const res = Bun.spawnSync(
      ["git", "log", "--no-merges", `--max-count=${maxCommits}`, "--format=%h%x1f%cI%x1f%s%x1f%b%x1e"],
      { cwd: rootDir, stdout: "pipe", stderr: "ignore" },
    );
    if (res.exitCode !== 0) return [];
    const commits: FullChangelogCommit[] = [];
    for (const rec of res.stdout.toString().split("\x1e")) {
      const trimmed = rec.trim();
      if (!trimmed) continue;
      const [hashRaw, isoRaw, subjectRaw, bodyRaw = ""] = trimmed.split("\x1f");
      const hash = hashRaw?.trim(), subject = subjectRaw?.trim();
      if (!hash || !subject || !isoRaw) continue;
      const dt = new Date(isoRaw.trim());
      if (Number.isNaN(dt.getTime())) continue;
      const pr = /\(#(\d+)\)\s*$/.exec(subject)?.[1];
      const conv = /^([a-z]+)(?:\(([^)]+)\))?!?:\s+/.exec(subject);
      const rawType = conv?.[1].toLowerCase() ?? "other";
      const type = COMMIT_TYPES.includes(rawType) ? rawType : "other";
      const scope = conv?.[2]?.trim() || undefined;
      const body = bodyRaw
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !/^(co-authored-by|signed-off-by|reviewed-by|change-id|cherry picked from):/i.test(l))
        .slice(0, 6);
      commits.push({
        hash,
        date: dt.toISOString().slice(0, 10),
        subject,
        type,
        ...(scope ? { scope } : {}),
        ...(pr ? { pr: Number(pr) } : {}),
        ...(body.length ? { body } : {}),
      });
    }
    return commits;
  } catch {
    return [];
  }
}

export function buildFullChangelogDocument(
  commits: readonly FullChangelogCommit[],
  rawEntries: readonly RawChangelogEntry[],
  options: { appName?: string } = {},
): FullChangelogDocument {
  const appName = options.appName?.trim() || "App";
  const commitsByDate = new Map<string, FullChangelogCommit[]>();
  const entriesByDate = groupByDate(rawEntries);
  const typeSet = new Set<string>();
  for (const c of commits) {
    if (!isValidIsoDate(c.date)) continue;
    typeSet.add(c.type);
    const list = commitsByDate.get(c.date) ?? [];
    list.push(c);
    commitsByDate.set(c.date, list);
  }
  const days: FullChangelogDay[] = [];
  for (const date of [...new Set([...commitsByDate.keys(), ...entriesByDate.keys()])].sort((a, b) => b.localeCompare(a))) {
    const dayCommits = commitsByDate.get(date) ?? [];
    const dayEntries = mergeEntries(entriesByDate.get(date) ?? []);
    if (dayCommits.length || dayEntries.length) {
      days.push({ date, label: formatIsoDate(date), commits: dayCommits, entries: dayEntries });
    }
  }
  const latest = commits[0];
  return {
    appName,
    ...(latest ? { latestHash: latest.hash, latestDate: latest.date } : {}),
    totalCommits: commits.length,
    types: [...typeSet].sort((a, b) => (COMMIT_TYPES.indexOf(a) + 1 || 999) - (COMMIT_TYPES.indexOf(b) + 1 || 999)),
    days,
  };
}

export function collectChangelogs(rootDir: string): { changelog: ChangelogDocument; fullChangelog: FullChangelogDocument } {
  let appName = "App";
  let defaultPlatforms: ChangelogPlatform[] = [];
  try {
    const m = JSON.parse(readFileSync(join(rootDir, "disposabl.json"), "utf8")) as { name?: unknown; platforms?: unknown };
    if (typeof m.name === "string" && m.name.trim()) appName = m.name.trim();
    if (Array.isArray(m.platforms)) {
      defaultPlatforms = m.platforms.map((p) => normalizeChangelogPlatform(String(p))).filter((p): p is ChangelogPlatform => p !== null);
    }
  } catch { /* ignore */ }

  const rawEntries: RawChangelogEntry[] = [];
  let order = 0;
  const rootPath = join(rootDir, "CHANGELOG.md");
  if (existsSync(rootPath) && statSync(rootPath).isFile()) {
    const parsed = parseRootChangelog(readFileSync(rootPath, "utf8"), { defaultPlatforms, startOrder: order });
    rawEntries.push(...parsed);
    order += parsed.length;
  }
  const fragDir = join(rootDir, ".changelog");
  if (existsSync(fragDir)) {
    for (const name of readdirSync(fragDir).filter((n) => n.endsWith(".md") && !n.startsWith(".") && !IGNORED.has(n.toLowerCase())).sort().reverse()) {
      const file = join(fragDir, name);
      const stat = statSync(file);
      if (stat.isFile()) {
        rawEntries.push(...parseChangelogFragment(readFileSync(file, "utf8"), { filename: name, fallbackDate: stat.mtime.toISOString().slice(0, 10), defaultPlatforms, order: order++ }));
      }
    }
  }
  const commits = collectGitCommits(rootDir);
  return {
    changelog: buildChangelogDocument(rawEntries, { appName }),
    fullChangelog: buildFullChangelogDocument(commits, rawEntries, { appName }),
  };
}

export function writeStaticChangelogs(rootDir: string, distDir = resolve(rootDir, "apps/app/dist/static")) {
  if (!existsSync(distDir)) return null;
  const { changelog, fullChangelog } = collectChangelogs(rootDir);
  const write = (rel: string, content: string) => {
    const out = join(distDir, rel);
    mkdirSync(resolve(out, ".."), { recursive: true });
    writeFileSync(out, content);
  };
  write("changelog.md", formatChangelogMd(changelog));
  write("changelog.json", JSON.stringify(changelog, null, 2) + "\n");
  write("changelog-full.md", formatFullChangelogMd(fullChangelog));
  write("changelog-full.json", JSON.stringify(fullChangelog, null, 2) + "\n");
  for (const day of changelog.days) {
    write(`changelog/${day.date}.md`, formatChangelogDayMd(changelog.appName, day));
    write(`changelog/${day.date}.json`, JSON.stringify(day, null, 2) + "\n");
  }
  for (const day of fullChangelog.days) {
    write(`changelog-full/${day.date}.md`, formatFullChangelogDayMd(fullChangelog.appName, day));
    write(`changelog-full/${day.date}.json`, JSON.stringify(day, null, 2) + "\n");
  }
  return { changelog, fullChangelog };
}
