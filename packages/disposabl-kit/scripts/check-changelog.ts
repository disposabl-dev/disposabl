import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("../../..", import.meta.url));
const SKIP_LABELS = new Set(["skip-changelog", "internal", "chore", "dependencies", "no-changelog"]);
const INTERNAL_TITLE = /^(chore|ci|docs|refactor|test|build|style)(\([^)]*\))?!?:\s/i;

function parseLabels(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim().toLowerCase());
  } catch {
    return raw
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
}

function getChangedFiles(baseRef: string): string[] {
  const candidates = [`origin/${baseRef}...HEAD`, `${baseRef}...HEAD`, "HEAD~1...HEAD"];
  for (const range of candidates) {
    try {
      const out = execFileSync("git", ["diff", "--name-only", range], {
        cwd: rootDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return out
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      // Try next diff range.
    }
  }
  return [];
}

function isUserFacingAppFile(path: string): boolean {
  if (!path.startsWith("apps/app/")) return false;
  if (
    path.endsWith("/routes.d.ts") ||
    path.endsWith("/package.json") ||
    path.endsWith("/AGENTS.md") ||
    /\/tsconfig(\.[^/]+)?\.json$/.test(path) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    path.startsWith("apps/app/tests/")
  ) {
    return false;
  }
  return true;
}

const baseRef = process.env.GITHUB_BASE_REF?.trim() || process.argv[2] || "main";
const prTitle = process.env.PR_TITLE?.trim() || "";
const labels = parseLabels(process.env.PR_LABELS);

if (labels.some((label) => SKIP_LABELS.has(label))) {
  console.log("Skipping customer changelog check (skip label present).");
  process.exit(0);
}

if (prTitle && INTERNAL_TITLE.test(prTitle)) {
  console.log(`Skipping customer changelog check for internal PR: ${prTitle}`);
  process.exit(0);
}

const changed = getChangedFiles(baseRef);
if (!changed.length) {
  console.log("No changed files detected against base ref; skipping changelog check.");
  process.exit(0);
}

const hasChangelogUpdate = changed.some(
  (file) =>
    file === "CHANGELOG.md" ||
    (file.startsWith(".changelog/") && file.endsWith(".md") && !file.endsWith("/README.md")),
);
if (hasChangelogUpdate) {
  console.log("Customer changelog update found.");
  process.exit(0);
}

const userFacing = changed.filter(isUserFacingAppFile);
if (!userFacing.length) {
  console.log("No user-facing app files changed; /changelog-full will record this change automatically.");
  process.exit(0);
}

console.error(
  [
    "This PR modifies user-facing app files without updating `CHANGELOG.md`.",
    "Add a short plain-English update at the top of `CHANGELOG.md` using `.agents/skills/disposabl-changelog/SKILL.md`,",
    "or add the `skip-changelog` label / use an internal PR title prefix (`chore:`, `refactor:`, `ci:`, `docs:`, `test:`).",
  ].join("\n"),
);
process.exit(1);
