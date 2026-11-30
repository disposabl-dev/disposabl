import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ciDir = dirname(fileURLToPath(import.meta.url));
const { buildCiPlugins } = await import(pathToFileURL(join(ciDir, "plugins.mjs")).href);

/** @param {string} cmd @param {string[]} args @param {import("node:child_process").ExecFileSyncOptions} [opts] */
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...opts }).trim();
}

/**
 * Upsert a plugin entry in a Codex marketplace.json document without disturbing other plugins.
 * @param {string} marketplaceJsonText
 * @param {{ name: string, category: string, authentication: boolean }} entryInfo
 */
export function upsertCodexMarketplace(marketplaceJsonText, entryInfo) {
  const doc = JSON.parse(marketplaceJsonText);
  if (!Array.isArray(doc.plugins)) {
    throw new Error("Target Codex marketplace.json does not contain a plugins array.");
  }
  const entry = {
    name: entryInfo.name,
    source: {
      source: "local",
      path: `./plugins/${entryInfo.name}`,
    },
    policy: {
      installation: "AVAILABLE",
      authentication: entryInfo.authentication ? "ON_INSTALL" : "ON_USE",
    },
    category: entryInfo.category,
  };
  const index = doc.plugins.findIndex(item => item?.name === entryInfo.name);
  if (index >= 0) {
    doc.plugins[index] = entry;
  } else {
    doc.plugins.push(entry);
  }
  return JSON.stringify(doc, null, 2) + "\n";
}

/**
 * Upsert a git-subdir plugin entry in a Claude Code marketplace.json document.
 * @param {string} marketplaceJsonText
 * @param {{
 *   name: string,
 *   description: string,
 *   author: { name: string, email?: string, url?: string },
 *   category: string,
 *   repositoryUrl: string,
 *   pluginPath: string,
 *   ref: string,
 *   sha?: string,
 *   homepage?: string,
 * }} entryInfo
 */
export function upsertClaudeMarketplace(marketplaceJsonText, entryInfo) {
  const doc = JSON.parse(marketplaceJsonText);
  if (!Array.isArray(doc.plugins)) {
    throw new Error("Target Claude marketplace.json does not contain a plugins array.");
  }
  const entry = {
    name: entryInfo.name,
    description: entryInfo.description,
    author: {
      name: entryInfo.author.name,
      ...(entryInfo.author.email ? { email: entryInfo.author.email } : {}),
    },
    category: entryInfo.category,
    source: {
      source: "git-subdir",
      url: entryInfo.repositoryUrl.endsWith(".git") ? entryInfo.repositoryUrl : `${entryInfo.repositoryUrl}.git`,
      path: entryInfo.pluginPath,
      ref: entryInfo.ref,
      ...(entryInfo.sha ? { sha: entryInfo.sha } : {}),
    },
    ...(entryInfo.homepage ? { homepage: entryInfo.homepage } : {}),
  };
  const index = doc.plugins.findIndex(item => item?.name === entryInfo.name);
  if (index >= 0) {
    doc.plugins[index] = entry;
  } else {
    doc.plugins.push(entry);
  }
  return JSON.stringify(doc, null, 2) + "\n";
}

/**
 * Prepare a Codex plugin submission package (and optionally open/update a PR to the upstream Codex marketplace repo).
 * @param {{
 *   built: ReturnType<typeof buildCiPlugins>,
 *   distDir: string,
 *   outDir: string,
 *   upstreamRepo: string,
 *   dryRun: boolean,
 *   token?: string,
 * }} opts
 */
export function submitCodexPlugin(opts) {
  const { built, distDir, outDir, upstreamRepo, dryRun, token } = opts;
  if (!built.codexEnabled || !built.slug) {
    return { skipped: true, reason: "codex-plugin is not enabled in disposabl.json." };
  }
  const pluginSrc = join(distDir, "plugins/codex", built.slug);
  const submissionDir = join(outDir, "codex");
  mkdirSync(submissionDir, { recursive: true });
  cpSync(pluginSrc, join(submissionDir, built.slug), { recursive: true });

  const metadata = {
    target: "codex",
    upstreamRepository: upstreamRepo,
    pluginName: built.slug,
    version: built.version,
    mcpUrl: built.mcpUrl,
    category: built.category,
    authentication: built.authentication ? "ON_INSTALL" : "ON_USE",
    pluginPathInUpstream: `plugins/${built.slug}`,
    marketplacePathInUpstream: ".agents/plugins/marketplace.json",
  };
  writeFileSync(join(submissionDir, "codex-submission.json"), JSON.stringify(metadata, null, 2) + "\n");

  const env = token ? { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token } : process.env;
  let prUrl;
  let patchPath;

  const work = mkdtempSync(join(tmpdir(), "disposabl-codex-submit-"));
  try {
    const cloneUrl = token
      ? `https://x-access-token:${token}@github.com/${upstreamRepo}.git`
      : `https://github.com/${upstreamRepo}.git`;
    run("git", ["clone", "--depth=1", cloneUrl, work], { env, stdio: ["ignore", "pipe", "pipe"] });
    const branch = `submit-plugin/${built.slug}`;
    run("git", ["checkout", "-B", branch], { cwd: work, env });

    const targetPluginDir = join(work, "plugins", built.slug);
    rmSync(targetPluginDir, { recursive: true, force: true });
    mkdirSync(dirname(targetPluginDir), { recursive: true });
    cpSync(pluginSrc, targetPluginDir, { recursive: true });

    const marketplacePath = join(work, ".agents/plugins/marketplace.json");
    const updatedMarketplace = upsertCodexMarketplace(readFileSync(marketplacePath, "utf8"), {
      name: built.slug,
      category: built.category,
      authentication: built.authentication,
    });
    writeFileSync(marketplacePath, updatedMarketplace);

    run("git", ["add", "-A"], { cwd: work, env });
    const diff = run("git", ["diff", "--cached"], { cwd: work, env });
    patchPath = join(submissionDir, "codex-submission.patch");
    writeFileSync(patchPath, diff ? diff + "\n" : "");

    if (!dryRun) {
      if (!token) {
        throw new Error("SUBMISSION_GITHUB_TOKEN is required to open a Codex submission PR (dry_run=false).");
      }
      if (!diff) {
        return { skipped: false, unchanged: true, patchPath, metadata };
      }
      run("git", ["config", "user.name", "github-actions[bot]"], { cwd: work, env });
      run("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], { cwd: work, env });
      run("git", ["commit", "-m", `feat(plugins): add ${built.slug} plugin v${built.version}`], { cwd: work, env });

      const actor = run("gh", ["api", "user", "--jq", ".login"], { env });
      const [upstreamOwner, upstreamName] = upstreamRepo.split("/");
      if (actor.toLowerCase() !== upstreamOwner.toLowerCase()) {
        run("gh", ["repo", "fork", upstreamRepo, "--clone=false"], { env, stdio: "inherit" });
      }
      const forkRepo = `${actor}/${upstreamName}`;
      run("git", ["remote", "set-url", "origin", `https://x-access-token:${token}@github.com/${forkRepo}.git`], {
        cwd: work,
        env,
      });
      run("git", ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`], { cwd: work, env });

      const existingPr = run(
        "gh",
        ["pr", "list", "--repo", upstreamRepo, "--head", `${actor}:${branch}`, "--state", "open", "--json", "url", "--jq", ".[0].url // empty"],
        { env },
      );
      if (existingPr) {
        prUrl = existingPr;
      } else {
        const body = [
          `Submits the **${built.displayName}** (\`${built.slug}\`) Codex plugin v${built.version}.`,
          "",
          `- **MCP Server**: \`${built.mcpUrl}\``,
          `- **Homepage**: ${built.homepage}`,
          ...(built.repository ? [`- **Source Repository**: ${built.repository}`] : []),
          `- **Skills**: ${built.skills.codex.map(s => `\`${s.name}\``).join(", ") || "None"}`,
        ].join("\n");
        prUrl = run(
          "gh",
          [
            "pr",
            "create",
            "--repo",
            upstreamRepo,
            "--head",
            `${actor}:${branch}`,
            "--title",
            `Add ${built.displayName} plugin (${built.slug} v${built.version})`,
            "--body",
            body,
          ],
          { env },
        );
      }
    }
  } catch (error) {
    if (!dryRun) throw error;
    return {
      skipped: false,
      dryRun: true,
      warning: `Prepared local Codex bundle; could not diff against ${upstreamRepo}: ${error.message}`,
      metadata,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  return { skipped: false, dryRun, prUrl, patchPath, metadata };
}

/**
 * Prepare a Claude Code plugin submission bundle for https://claude.ai/directory/manage
 * and optionally open/update a PR against a custom Claude marketplace repository.
 * @param {{
 *   built: ReturnType<typeof buildCiPlugins>,
 *   distDir: string,
 *   outDir: string,
 *   branch: string,
 *   pluginsSha?: string,
 *   claudeRepo?: string,
 *   dryRun: boolean,
 *   token?: string,
 * }} opts
 */
export function submitClaudePlugin(opts) {
  const { built, distDir, outDir, branch, pluginsSha, claudeRepo, dryRun, token } = opts;
  if (!built.claudeEnabled || !built.slug) {
    return { skipped: true, reason: "claude-plugin is not enabled in disposabl.json." };
  }
  const pluginSrc = join(distDir, "plugins/claude-code", built.slug);
  const submissionDir = join(outDir, "claude-code");
  mkdirSync(submissionDir, { recursive: true });
  cpSync(pluginSrc, join(submissionDir, built.slug), { recursive: true });

  const submissionPayload = {
    portal: "https://claude.ai/directory/manage",
    name: built.slug,
    displayName: built.displayName,
    version: built.version,
    description: built.description,
    author: built.author,
    homepage: built.homepage,
    repository: built.repository,
    license: built.license,
    category: built.claudeCategory,
    mcpUrl: built.mcpUrl,
    gitSource: built.repository
      ? {
          source: "git-subdir",
          url: `${built.repository}.git`,
          path: `plugins/claude-code/${built.slug}`,
          ref: branch,
          ...(pluginsSha ? { sha: pluginsSha } : {}),
        }
      : undefined,
    skills: built.skills.claude,
  };
  writeFileSync(
    join(submissionDir, "claude-directory-submission.json"),
    JSON.stringify(submissionPayload, null, 2) + "\n",
  );

  let prUrl;
  let patchPath;
  if (claudeRepo && built.repository) {
    const env = token ? { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token } : process.env;
    const work = mkdtempSync(join(tmpdir(), "disposabl-claude-submit-"));
    try {
      const cloneUrl = token
        ? `https://x-access-token:${token}@github.com/${claudeRepo}.git`
        : `https://github.com/${claudeRepo}.git`;
      run("git", ["clone", "--depth=1", cloneUrl, work], { env, stdio: ["ignore", "pipe", "pipe"] });
      const prBranch = `submit-plugin/${built.slug}`;
      run("git", ["checkout", "-B", prBranch], { cwd: work, env });

      const marketplacePath = join(work, ".claude-plugin/marketplace.json");
      const updated = upsertClaudeMarketplace(readFileSync(marketplacePath, "utf8"), {
        name: built.slug,
        description: built.description,
        author: built.author,
        category: built.claudeCategory,
        repositoryUrl: built.repository,
        pluginPath: `plugins/claude-code/${built.slug}`,
        ref: branch,
        sha: pluginsSha,
        homepage: built.homepage,
      });
      writeFileSync(marketplacePath, updated);

      run("git", ["add", ".claude-plugin/marketplace.json"], { cwd: work, env });
      const diff = run("git", ["diff", "--cached"], { cwd: work, env });
      patchPath = join(submissionDir, "claude-submission.patch");
      writeFileSync(patchPath, diff ? diff + "\n" : "");

      if (!dryRun && diff) {
        if (!token) {
          throw new Error("SUBMISSION_GITHUB_TOKEN is required to open a Claude marketplace PR (dry_run=false).");
        }
        run("git", ["config", "user.name", "github-actions[bot]"], { cwd: work, env });
        run("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], { cwd: work, env });
        run("git", ["commit", "-m", `feat(plugins): add ${built.slug} plugin v${built.version}`], { cwd: work, env });

        const actor = run("gh", ["api", "user", "--jq", ".login"], { env });
        const [owner, repoName] = claudeRepo.split("/");
        if (actor.toLowerCase() !== owner.toLowerCase()) {
          run("gh", ["repo", "fork", claudeRepo, "--clone=false"], { env, stdio: "inherit" });
        }
        const forkRepo = `${actor}/${repoName}`;
        run("git", ["remote", "set-url", "origin", `https://x-access-token:${token}@github.com/${forkRepo}.git`], {
          cwd: work,
          env,
        });
        run("git", ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${prBranch}`], { cwd: work, env });

        const existingPr = run(
          "gh",
          ["pr", "list", "--repo", claudeRepo, "--head", `${actor}:${prBranch}`, "--state", "open", "--json", "url", "--jq", ".[0].url // empty"],
          { env },
        );
        prUrl =
          existingPr ||
          run(
            "gh",
            [
              "pr",
              "create",
              "--repo",
              claudeRepo,
              "--head",
              `${actor}:${prBranch}`,
              "--title",
              `Add ${built.displayName} plugin (${built.slug} v${built.version})`,
              "--body",
              `Submits **${built.displayName}** (\`${built.slug}\` v${built.version}) pointing to \`${built.repository}\` (\`${branch}\` branch, \`plugins/claude-code/${built.slug}\`).`,
            ],
            { env },
          );
      }
    } catch (error) {
      if (!dryRun) throw error;
      return {
        skipped: false,
        dryRun: true,
        warning: `Prepared Claude directory bundle; could not diff against ${claudeRepo}: ${error.message}`,
        submissionPayload,
      };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  return { skipped: false, dryRun, prUrl, patchPath, submissionPayload };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  /** @param {string} flag */
  const flag = name => {
    const idx = args.indexOf(name);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const root = resolve(flag("--root") ?? process.env.GITHUB_WORKSPACE ?? process.cwd());
  const outDir = resolve(flag("--out") ?? join(process.env.RUNNER_TEMP ?? tmpdir(), "plugin-submissions"));
  const distDir = resolve(flag("--dist") ?? join(process.env.RUNNER_TEMP ?? tmpdir(), "plugins-dist"));
  const archivesDir = resolve(flag("--archives") ?? join(process.env.RUNNER_TEMP ?? tmpdir(), "plugin-archives"));
  const target = flag("--target") ?? "all";
  const codexRepo = flag("--codex-repo") ?? "openai/plugins";
  const claudeRepo = flag("--claude-repo") || undefined;
  const branch = flag("--branch") ?? "agent-plugins";
  const pluginsSha = flag("--plugins-sha") || undefined;
  const origin = flag("--origin") || undefined;
  const repository = flag("--repository") || process.env.GITHUB_REPOSITORY || undefined;
  const previousDir = flag("--previous") ? resolve(flag("--previous")) : undefined;
  const dryRun = (flag("--dry-run") ?? "true") !== "false";
  const token = process.env.SUBMISSION_GITHUB_TOKEN || undefined;

  const built = buildCiPlugins({ root, outDir: distDir, archivesDir, origin, repository, previousDir, branch });
  if (!built.enabled) {
    console.log("No plugin platforms enabled in disposabl.json.");
    process.exit(0);
  }

  /** @type {string[]} */
  const summary = [`## Plugin Submission Summary (${built.slug} v${built.version})`, ""];
  if (target === "all" || target === "codex") {
    const codex = submitCodexPlugin({ built, distDir, outDir, upstreamRepo: codexRepo, dryRun, token });
    summary.push("### Codex (`openai/plugins`)");
    if (codex.skipped) summary.push(`- Skipped: ${codex.reason}`);
    else if (codex.prUrl) summary.push(`- Opened/updated PR: ${codex.prUrl}`);
    else summary.push(`- Dry run complete (${codex.warning ?? `patch generated for ${codexRepo}`}). Re-run with \`dry_run=false\` and \`SUBMISSION_GITHUB_TOKEN\` to open a PR automatically.`);
    summary.push("");
  }
  if (target === "all" || target === "claude") {
    const claude = submitClaudePlugin({ built, distDir, outDir, branch, pluginsSha, claudeRepo, dryRun, token });
    summary.push("### Claude Code (`claude.ai/directory/manage`)");
    if (claude.skipped) summary.push(`- Skipped: ${claude.reason}`);
    else {
      summary.push("- Submit official Claude directory listing at: https://claude.ai/directory/manage");
      summary.push(`- Bundle & metadata written to \`claude-code/claude-directory-submission.json\` (\`plugins/claude-code/${built.slug}\` on branch \`${branch}\`).`);
      if (claude.prUrl) summary.push(`- Marketplace PR: ${claude.prUrl}`);
      else if (claude.warning) summary.push(`- Note: ${claude.warning}`);
    }
    summary.push("");
  }
  const text = summary.join("\n");
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
  console.log(text);
}
