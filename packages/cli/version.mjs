import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8" }).trim();
const raw = readFileSync(0, "utf8").trim();
const published = raw ? JSON.parse(raw) : null;
const version = published?.version;
const gitHead = published?.gitHead;

const cliPaths = [
  ":(top)packages/cli",
  ":(top)disposabl.json",
  ":(top)packages/disposabl-kit/scripts/platforms.ts",
  ":(top)packages/disposabl-kit/scripts/cli-manifest.ts",
];

function isAncestor(commit) {
  if (!commit) return false;
  return spawnSync("git", ["merge-base", "--is-ancestor", commit, "HEAD"], { stdio: "ignore" }).status === 0;
}

function bumpSemver(current, type) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(current || "").trim());
  if (!match) throw new Error(`Invalid semantic version: ${current}`);
  let [major, minor, patch] = match.slice(1, 4).map(Number);
  if (type === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (type === "minor") {
    minor += 1;
    patch = 0;
  } else if (type === "patch") {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function releaseType() {
  if (!version) return "initial";
  // Legacy releases before the unified starter rewrite have a gitHead outside this history.
  if (!isAncestor(gitHead)) return "major";

  const messages = run("git", "log", "-z", "--format=%B", `${gitHead}..HEAD`, "--", ...cliPaths)
    .split("\0")
    .filter(Boolean);
  if (!messages.length) return null; // Already published or no CLI changes.

  const breaking = (message) =>
    /^\w+(\([^)]+\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message);
  if (messages.some(breaking)) return "major";
  if (messages.some((message) => /^feat(\([^)]+\))?:/.test(message))) return "minor";
  return "patch";
}

const bump = releaseType();
if (bump) {
  const head = run("git", "rev-parse", "HEAD");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const nextVersion = bump === "initial" ? pkg.version : bumpSemver(version, bump);
  pkg.version = nextVersion;
  pkg.gitHead = head;
  writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");
  console.log(`v${nextVersion}`);
}
