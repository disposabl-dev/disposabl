import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ciDir = dirname(fileURLToPath(import.meta.url));
const kitPluginsPath = resolve(ciDir, "../../packages/disposabl-kit/server/plugins-build.mjs");
const { writePlugins } = await import(pathToFileURL(kitPluginsPath).href);

/** @param {string} file @param {Record<string, string | boolean | undefined>} values */
function writeOutputs(file, values) {
  if (!file) return;
  const lines = Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${String(value)}`);
  if (lines.length > 0) appendFileSync(file, lines.join("\n") + "\n");
}

/** @param {string} cwd @param {string[]} args @param {import("node:child_process").ExecFileSyncOptions} [opts] */
function git(cwd, args, opts = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", ...opts }).trim();
}

/** @param {string} sourceDir @param {string} archivePath */
function packTarGz(sourceDir, archivePath) {
  mkdirSync(dirname(archivePath), { recursive: true });
  execFileSync("tar", ["-czf", archivePath, "-C", sourceDir, "."], { stdio: "inherit" });
}

/**
 * Build, validate, and archive Claude Code & Codex plugins for CI.
 * @param {{
 *   root: string,
 *   outDir: string,
 *   archivesDir: string,
 *   origin?: string,
 *   repository?: string,
 *   previousDir?: string,
 *   version?: string,
 *   branch?: string,
 * }} opts
 */
export function buildCiPlugins(opts) {
  const branch = opts.branch ?? "agent-plugins";
  mkdirSync(opts.outDir, { recursive: true });
  mkdirSync(opts.archivesDir, { recursive: true });

  const result = writePlugins(opts.root, {
    outputDir: opts.outDir,
    origin: opts.origin,
    repository: opts.repository,
    previousDir: opts.previousDir,
    version: opts.version,
  });

  if (!result.enabled) {
    return { ...result, archives: [], claudeUrl: "", codexUrl: "" };
  }

  const repoSlug = result.repositorySlug ?? opts.repository ?? "";
  const claudeUrl =
    result.claudeEnabled && repoSlug
      ? `https://github.com/${repoSlug}/tree/${branch}/plugins/claude-code/${result.slug}`
      : "";
  const codexUrl =
    result.codexEnabled && repoSlug
      ? `https://github.com/${repoSlug}/tree/${branch}/plugins/codex/${result.slug}`
      : "";

  /** @type {string[]} */
  const archives = [];
  if (result.claudeEnabled) {
    const dir = join(opts.outDir, "plugins/claude-code", result.slug);
    const archive = join(opts.archivesDir, `${result.slug}-claude-plugin-v${result.version}.tar.gz`);
    packTarGz(dir, archive);
    archives.push(archive);
  }
  if (result.codexEnabled) {
    const dir = join(opts.outDir, "plugins/codex", result.slug);
    const archive = join(opts.archivesDir, `${result.slug}-codex-plugin-v${result.version}.tar.gz`);
    packTarGz(dir, archive);
    archives.push(archive);
  }

  const manifest = {
    slug: result.slug,
    displayName: result.displayName,
    version: result.version,
    changed: result.changed,
    branch,
    marketplaceName: result.marketplaceName,
    mcpUrl: result.mcpUrl,
    homepage: result.homepage,
    repository: result.repository,
    repositorySlug: repoSlug || undefined,
    description: result.description,
    author: result.author,
    license: result.license,
    category: result.category,
    claudeCategory: result.claudeCategory,
    authentication: result.authentication,
    claude: result.claudeEnabled
      ? {
          path: `plugins/claude-code/${result.slug}`,
          marketplacePath: ".claude-plugin/marketplace.json",
          url: claudeUrl || undefined,
          archive: `${result.slug}-claude-plugin-v${result.version}.tar.gz`,
          skills: result.skills.claude,
        }
      : null,
    codex: result.codexEnabled
      ? {
          path: `plugins/codex/${result.slug}`,
          marketplacePath: ".agents/plugins/marketplace.json",
          url: codexUrl || undefined,
          archive: `${result.slug}-codex-plugin-v${result.version}.tar.gz`,
          skills: result.skills.codex,
        }
      : null,
  };
  writeFileSync(join(opts.archivesDir, "submission-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  return { ...result, archives, claudeUrl, codexUrl, manifest };
}

/**
 * Push generated plugin files to the repository's distribution branch (default: `plugins`)
 * so Claude Code and Codex marketplaces automatically receive updates.
 * @param {{
 *   repoDir: string,
 *   distDir: string,
 *   branch?: string,
 *   version: string,
 *   sourceSha?: string,
 *   remote?: string,
 * }} opts
 */
export function publishPluginsBranch(opts) {
  const branch = opts.branch ?? "agent-plugins";
  const remote = opts.remote ?? "origin";
  const work = mkdtempSync(join(tmpdir(), "disposabl-plugins-branch-"));
  try {
    const remoteUrl = git(opts.repoDir, ["config", "--get", `remote.${remote}.url`]);
    let hasRemoteBranch = false;
    try {
      const ls = git(opts.repoDir, ["ls-remote", "--heads", remote, branch]);
      hasRemoteBranch = ls.length > 0;
    } catch {
      hasRemoteBranch = false;
    }

    git(work, ["init", "--quiet", `--initial-branch=${branch}`]);
    git(work, ["remote", "add", "origin", remoteUrl]);
    git(work, ["config", "user.name", "github-actions[bot]"]);
    git(work, ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);

    if (hasRemoteBranch) {
      git(work, ["fetch", "--depth=1", "origin", branch]);
      git(work, ["checkout", "-B", branch, "FETCH_HEAD"]);
      for (const entry of readdirSync(work)) {
        if (entry === ".git") continue;
        rmSync(join(work, entry), { recursive: true, force: true });
      }
    }

    cpSync(opts.distDir, work, { recursive: true });
    git(work, ["add", "-A"]);
    const status = git(work, ["status", "--porcelain"]);
    if (!status) {
      const sha = hasRemoteBranch ? git(work, ["rev-parse", "HEAD"]) : "";
      return { pushed: false, commitSha: sha };
    }

    const suffix = opts.sourceSha ? ` (from ${opts.sourceSha.slice(0, 7)})` : "";
    git(work, ["commit", "-m", `chore(plugins): publish v${opts.version}${suffix}`]);
    const commitSha = git(work, ["rev-parse", "HEAD"]);
    git(work, ["push", "origin", `HEAD:refs/heads/${branch}`]);
    return { pushed: true, commitSha };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** @param {ReturnType<typeof buildCiPlugins>} built @param {string} branch */
function formatSummary(built, branch) {
  const repoRef = built.repositorySlug ?? "<owner>/<repo>";
  const lines = [
    `### Agent Plugins (v${built.version})`,
    "",
    `- **MCP endpoint**: \`${built.mcpUrl}\``,
    `- **Branch**: \`${branch}\`${built.changed ? " (updated)" : " (unchanged)"}`,
    "",
  ];
  if (built.claudeEnabled) {
    lines.push(
      "#### Claude Code",
      "```sh",
      `claude plugin marketplace add https://github.com/${repoRef}.git#${branch}`,
      `claude plugin install ${built.slug}@${built.marketplaceName}`,
      "```",
      "",
    );
  }
  if (built.codexEnabled) {
    lines.push(
      "#### Codex",
      "```sh",
      `codex plugin marketplace add ${repoRef} --ref ${branch}`,
      `codex plugin add ${built.slug}@${built.marketplaceName}`,
      "```",
      "",
    );
  }
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, ...rest] = process.argv.slice(2);
  /** @param {string} flag */
  const flagValue = flag => {
    const idx = rest.indexOf(flag);
    return idx >= 0 ? rest[idx + 1] : undefined;
  };

  if (command === "build") {
    const root = resolve(flagValue("--root") ?? process.env.GITHUB_WORKSPACE ?? process.cwd());
    const outDir = resolve(flagValue("--out") ?? join(process.env.RUNNER_TEMP ?? tmpdir(), "plugins-dist"));
    const archivesDir = resolve(flagValue("--archives") ?? join(process.env.RUNNER_TEMP ?? tmpdir(), "plugin-archives"));
    const origin = flagValue("--origin") || undefined;
    const repository = flagValue("--repository") || process.env.GITHUB_REPOSITORY || undefined;
    const previousDir = flagValue("--previous") ? resolve(flagValue("--previous")) : undefined;
    const version = flagValue("--version") || undefined;
    const branch = flagValue("--branch") || "agent-plugins";

    const built = buildCiPlugins({ root, outDir, archivesDir, origin, repository, previousDir, version, branch });
    writeOutputs(process.env.GITHUB_OUTPUT ?? "", {
      enabled: built.enabled,
      changed: built.changed,
      version: built.version ?? "",
      slug: built.slug ?? "",
      marketplace: built.marketplaceName ?? "",
      mcp_url: built.mcpUrl ?? "",
      claude_enabled: built.claudeEnabled,
      codex_enabled: built.codexEnabled,
      claude_url: built.claudeUrl,
      codex_url: built.codexUrl,
    });
    if (built.enabled && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatSummary(built, branch));
    }
    console.log(
      built.enabled
        ? `Built plugins v${built.version} (changed=${built.changed}) for ${built.slug} -> ${built.mcpUrl}`
        : "No plugins enabled.",
    );
  } else if (command === "publish") {
    const repoDir = resolve(flagValue("--repo") ?? process.env.GITHUB_WORKSPACE ?? process.cwd());
    const distDir = resolve(flagValue("--dist") ?? join(process.env.RUNNER_TEMP ?? tmpdir(), "plugins-dist"));
    const branch = flagValue("--branch") ?? "agent-plugins";
    const version = flagValue("--version");
    const sourceSha = flagValue("--sha") ?? process.env.GITHUB_SHA;
    if (!version) throw new Error("--version is required for publish.");

    const result = publishPluginsBranch({ repoDir, distDir, branch, version, sourceSha });
    writeOutputs(process.env.GITHUB_OUTPUT ?? "", {
      pushed: result.pushed,
      commit_sha: result.commitSha,
    });
    console.log(
      result.pushed
        ? `Published plugins v${version} to branch ${branch} (${result.commitSha})`
        : `Branch ${branch} is already up to date (${result.commitSha})`,
    );
  } else {
    throw new Error(`Usage: bun .github/ci/plugins.mjs <build|publish> [options]`);
  }
}
