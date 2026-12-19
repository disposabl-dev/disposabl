import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("../../..", import.meta.url));
const SKIP_LABELS = new Set(["skip-changelog", "internal", "chore", "dependencies", "no-changelog"]);
const INTERNAL_TITLE = /^(chore|ci|docs|refactor|test|build|style)(\([^)]*\))?!?:\s/i;

function parseLabels(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim().toLowerCase());
  } catch { /* fallback to CSV */ }
  return raw.split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
}

function getChangedFiles(baseRef: string): string[] {
  for (const range of [`origin/${baseRef}...HEAD`, `${baseRef}...HEAD`, "HEAD~1...HEAD"]) {
    const res = Bun.spawnSync(["git", "diff", "--name-only", range], { cwd: rootDir, stdout: "pipe", stderr: "ignore" });
    if (res.exitCode === 0) return res.stdout.toString().split("\n").map((l) => l.trim()).filter(Boolean);
  }
  return [];
}

const isUserFacingAppFile = (path: string) =>
  path.startsWith("apps/app/") &&
  !path.startsWith("apps/app/tests/") &&
  !/\/(routes\.d\.ts|package\.json|AGENTS\.md|tsconfig(\.[^/]+)?\.json)$/.test(path) &&
  !/\.(test|spec)\.[cm]?[jt]sx?$/.test(path);

const baseRef = process.env.GITHUB_BASE_REF?.trim() || process.argv[2] || "main";
const prTitle = process.env.PR_TITLE?.trim() || "";
if (parseLabels(process.env.PR_LABELS).some((l) => SKIP_LABELS.has(l))) process.exit(0);
if (prTitle && INTERNAL_TITLE.test(prTitle)) process.exit(0);

const changed = getChangedFiles(baseRef);
if (!changed.length) process.exit(0);
if (changed.some((f) => f === "CHANGELOG.md" || (f.startsWith(".changelog/") && f.endsWith(".md") && !f.endsWith("/README.md")))) {
  process.exit(0);
}
if (!changed.some(isUserFacingAppFile)) process.exit(0);

console.error(
  "This PR modifies user-facing app files without updating `CHANGELOG.md`.\n" +
    "Add a short plain-English update at the top of `CHANGELOG.md` using `.agents/skills/disposabl-changelog/SKILL.md`,\n" +
    "or add the `skip-changelog` label / use an internal PR title prefix (`chore:`, `refactor:`, `ci:`, `docs:`, `test:`).",
);
process.exit(1);
