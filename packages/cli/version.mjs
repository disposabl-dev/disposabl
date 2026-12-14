import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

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
  if (bump === "initial") {
    run("npm", "pkg", "set", `gitHead=${head}`);
    const current = run("npm", "pkg", "get", "version").replace(/^"|"$/g, "");
    console.log(`v${current}`);
  } else {
    run("npm", "pkg", "set", `version=${version}`, `gitHead=${head}`);
    console.log(run("npm", "version", bump, "--no-git-tag-version"));
  }
}
