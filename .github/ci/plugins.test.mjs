import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { buildPlugins, writePlugins } from "../../packages/disposabl-kit/server/plugins-build.mjs";
import { buildCiPlugins, publishPluginsBranch } from "./plugins.mjs";
import { submitClaudePlugin, upsertClaudeMarketplace, upsertCodexMarketplace } from "./submit-plugins.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");

function createFixture(t, { platforms = ["claude-plugin", "codex-plugin"], features = ["authentication"], appSlug = "demo-app", apiOrigin = "https://demo-app.disposabl.xyz" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-plugins-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "disposabl.json"),
    JSON.stringify({ appSlug, apiOrigin, platforms, features }, null, 2) + "\n",
  );
  mkdirSync(join(dir, "apps/apps/assets"), { recursive: true });
  writeFileSync(
    join(dir, "apps/apps/app.json"),
    JSON.stringify({ name: "Demo App", version: "0.1.0", icons: [{ src: "assets/icon.png" }] }, null, 2) + "\n",
  );
  cpSync(join(repoRoot, "apps/apps/assets/icon.png"), join(dir, "apps/apps/assets/icon.png"));
  mkdirSync(join(dir, ".claude/skills/claude-only"), { recursive: true });
  writeFileSync(
    join(dir, ".claude/skills/claude-only/SKILL.md"),
    "---\nname: claude-only\ndescription: Claude-specific workflow.\n---\n\n# Claude Only\n",
  );
  mkdirSync(join(dir, ".agents/skills/codex-only"), { recursive: true });
  writeFileSync(
    join(dir, ".agents/skills/codex-only/SKILL.md"),
    "---\nname: codex-only\ndescription: Codex-specific workflow.\n---\n\n# Codex Only\n",
  );
  mkdirSync(join(dir, "packages/skills/shared-skill"), { recursive: true });
  writeFileSync(
    join(dir, "packages/skills/shared-skill/SKILL.md"),
    "---\nname: shared-skill\ndescription: Shared workflow for both hosts.\n---\n\n# Shared\n",
  );
  return dir;
}

test("generates host-specific Claude Code and Codex plugins, merges skills, and cleans up disabled outputs", t => {
  const dir = createFixture(t);
  const first = writePlugins(dir, { repository: "example/demo-app" });
  assert.equal(first.enabled, true);
  assert.equal(first.claudeEnabled, true);
  assert.equal(first.codexEnabled, true);
  assert.equal(first.version, "0.1.0");
  assert.equal(first.mcpUrl, "https://demo-app.disposabl.xyz/mcp");

  // Verify check mode succeeds when up to date.
  assert.doesNotThrow(() => writePlugins(dir, { repository: "example/demo-app", check: true }));

  // Claude gets shared-skill + claude-only, not codex-only.
  assert.ok(existsSync(join(dir, ".claude-plugin/marketplace.json")));
  assert.ok(existsSync(join(dir, "plugins/claude-code/demo-app/skills/shared-skill/SKILL.md")));
  assert.ok(existsSync(join(dir, "plugins/claude-code/demo-app/skills/claude-only/SKILL.md")));
  assert.ok(!existsSync(join(dir, "plugins/claude-code/demo-app/skills/codex-only/SKILL.md")));
  const claudeMcp = JSON.parse(readFileSync(join(dir, "plugins/claude-code/demo-app/.mcp.json"), "utf8"));
  assert.deepEqual(claudeMcp, {
    mcpServers: { "demo-app": { type: "http", url: "https://demo-app.disposabl.xyz/mcp" } },
  });

  // Codex gets shared-skill + codex-only + icon, not claude-only.
  assert.ok(existsSync(join(dir, ".agents/plugins/marketplace.json")));
  assert.ok(existsSync(join(dir, "plugins/codex/demo-app/skills/shared-skill/SKILL.md")));
  assert.ok(existsSync(join(dir, "plugins/codex/demo-app/skills/codex-only/SKILL.md")));
  assert.ok(!existsSync(join(dir, "plugins/codex/demo-app/skills/claude-only/SKILL.md")));
  assert.ok(existsSync(join(dir, "plugins/codex/demo-app/assets/icon.png")));
  const codexMarketplace = JSON.parse(readFileSync(join(dir, ".agents/plugins/marketplace.json"), "utf8"));
  assert.equal(codexMarketplace.plugins[0].policy.authentication, "ON_INSTALL");

  // Disable codex-plugin and verify codex outputs are removed while authored skills remain untouched.
  const cfg = JSON.parse(readFileSync(join(dir, "disposabl.json"), "utf8"));
  cfg.platforms = ["claude-plugin"];
  cfg.features = [];
  writeFileSync(join(dir, "disposabl.json"), JSON.stringify(cfg, null, 2) + "\n");
  writePlugins(dir, { repository: "example/demo-app" });
  assert.ok(existsSync(join(dir, ".claude-plugin/marketplace.json")));
  assert.ok(!existsSync(join(dir, ".agents/plugins/marketplace.json")));
  assert.ok(!existsSync(join(dir, "plugins/codex")));
  assert.ok(existsSync(join(dir, ".agents/skills/codex-only/SKILL.md")));
});

test("automatically bumps plugin versions only when substantive content changes and publishes to plugins branch", t => {
  const dir = createFixture(t);
  const work = mkdtempSync(join(tmpdir(), "disposabl-plugins-ci-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const remote = join(work, "remote.git");
  execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir, stdio: "ignore" });

  // First build -> v0.1.0, changed=true
  const dist1 = join(work, "dist1");
  const arch1 = join(work, "arch1");
  const build1 = buildCiPlugins({ root: dir, outDir: dist1, archivesDir: arch1, repository: "example/demo-app" });
  assert.equal(build1.version, "0.1.0");
  assert.equal(build1.changed, true);
  assert.equal(build1.archives.length, 2);

  const pub1 = publishPluginsBranch({ repoDir: dir, distDir: dist1, version: build1.version, sourceSha: "a".repeat(40) });
  assert.equal(pub1.pushed, true);
  assert.match(pub1.commitSha, /^[0-9a-f]{40}$/);

  // Clone agent-plugins branch as previousDir -> unchanged content stays v0.1.0, changed=false
  const prev1 = join(work, "prev1");
  execFileSync("git", ["clone", "--branch", "agent-plugins", remote, prev1], { stdio: "ignore" });
  const dist2 = join(work, "dist2");
  const arch2 = join(work, "arch2");
  const build2 = buildCiPlugins({
    root: dir,
    outDir: dist2,
    archivesDir: arch2,
    repository: "example/demo-app",
    previousDir: prev1,
  });
  assert.equal(build2.version, "0.1.0");
  assert.equal(build2.changed, false);
  const pub2 = publishPluginsBranch({ repoDir: dir, distDir: dist2, version: build2.version });
  assert.equal(pub2.pushed, false);

  // Edit a skill -> automatically bumps to v0.1.1 and fast-forwards plugins branch
  writeFileSync(
    join(dir, "packages/skills/shared-skill/SKILL.md"),
    "---\nname: shared-skill\ndescription: Updated shared workflow.\n---\n\n# Updated\n",
  );
  const dist3 = join(work, "dist3");
  const arch3 = join(work, "arch3");
  const build3 = buildCiPlugins({
    root: dir,
    outDir: dist3,
    archivesDir: arch3,
    repository: "example/demo-app",
    previousDir: prev1,
  });
  assert.equal(build3.version, "0.1.1");
  assert.equal(build3.changed, true);
  const pub3 = publishPluginsBranch({ repoDir: dir, distDir: dist3, version: build3.version, sourceSha: "b".repeat(40) });
  assert.equal(pub3.pushed, true);
  assert.notEqual(pub3.commitSha, pub1.commitSha);

  // Manual higher version in app.json -> uses explicit 1.0.0
  const prev2 = join(work, "prev2");
  execFileSync("git", ["clone", "--branch", "agent-plugins", remote, prev2], { stdio: "ignore" });
  const appJson = JSON.parse(readFileSync(join(dir, "apps/apps/app.json"), "utf8"));
  appJson.version = "1.0.0";
  writeFileSync(join(dir, "apps/apps/app.json"), JSON.stringify(appJson, null, 2) + "\n");
  const build4 = buildCiPlugins({
    root: dir,
    outDir: join(work, "dist4"),
    archivesDir: join(work, "arch4"),
    repository: "example/demo-app",
    previousDir: prev2,
  });
  assert.equal(build4.version, "1.0.0");
  assert.equal(build4.changed, true);
});

test("rejects invalid origins, missing skill frontmatter, and symlinked skills", t => {
  const dir = createFixture(t);
  assert.throws(() => buildPlugins(dir, { origin: "http://public.example" }), /HTTPS origin/);
  assert.throws(() => buildPlugins(dir, { origin: "https://example.com/nested" }), /HTTPS origin/);

  writeFileSync(join(dir, "packages/skills/shared-skill/SKILL.md"), "# No frontmatter\n");
  assert.throws(() => buildPlugins(dir), /missing YAML frontmatter/);

  const symDir = createFixture(t);
  symlinkSync(join(symDir, "disposabl.json"), join(symDir, "packages/skills/shared-skill/leak.json"));
  assert.throws(() => buildPlugins(symDir), /cannot be symlinks/);
});

test("marketplace submission helpers upsert entries cleanly and generate Claude directory payload", t => {
  const codexBase = JSON.stringify({
    name: "openai-curated",
    plugins: [{ name: "linear", source: { source: "local", path: "./plugins/linear" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }],
  });
  const codexAdded = JSON.parse(upsertCodexMarketplace(codexBase, { name: "disposabl", category: "Developer Tools", authentication: true }));
  assert.equal(codexAdded.plugins.length, 2);
  assert.deepEqual(codexAdded.plugins[1], {
    name: "disposabl",
    source: { source: "local", path: "./plugins/disposabl" },
    policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
    category: "Developer Tools",
  });
  const codexUpdated = JSON.parse(
    upsertCodexMarketplace(JSON.stringify(codexAdded), { name: "disposabl", category: "Productivity", authentication: false }),
  );
  assert.equal(codexUpdated.plugins.length, 2);
  assert.equal(codexUpdated.plugins[1].policy.authentication, "ON_USE");
  assert.equal(codexUpdated.plugins[1].category, "Productivity");

  const claudeBase = JSON.stringify({ name: "team-marketplace", owner: { name: "Team" }, plugins: [] });
  const claudeAdded = JSON.parse(
    upsertClaudeMarketplace(claudeBase, {
      name: "disposabl",
      description: "Build apps",
      author: { name: "Disposabl" },
      category: "development",
      repositoryUrl: "https://github.com/disposabl-dev/disposabl",
      pluginPath: "plugins/claude-code/disposabl",
      ref: "plugins",
      sha: "c".repeat(40),
      homepage: "https://www.disposabl.dev",
    }),
  );
  assert.equal(claudeAdded.plugins.length, 1);
  assert.deepEqual(claudeAdded.plugins[0].source, {
    source: "git-subdir",
    url: "https://github.com/disposabl-dev/disposabl.git",
    path: "plugins/claude-code/disposabl",
    ref: "plugins",
    sha: "c".repeat(40),
  });

  const dir = createFixture(t);
  const work = mkdtempSync(join(tmpdir(), "disposabl-submit-test-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const built = buildCiPlugins({ root: dir, outDir: join(work, "dist"), archivesDir: join(work, "arch"), repository: "example/demo-app" });
  const claudeSub = submitClaudePlugin({
    built,
    distDir: join(work, "dist"),
    outDir: join(work, "sub"),
    branch: "plugins",
    pluginsSha: "d".repeat(40),
    dryRun: true,
  });
  assert.equal(claudeSub.skipped, false);
  const saved = JSON.parse(readFileSync(join(work, "sub/claude-code/claude-directory-submission.json"), "utf8"));
  assert.equal(saved.portal, "https://claude.ai/directory/manage");
  assert.equal(saved.gitSource.path, "plugins/claude-code/demo-app");
  assert.equal(saved.gitSource.sha, "d".repeat(40));
});

test("root repository plugin manifests stay up to date whenever plugin platforms are enabled", () => {
  const rootConfig = JSON.parse(readFileSync(join(repoRoot, "disposabl.json"), "utf8"));
  const hasPlugins = Array.isArray(rootConfig.platforms) &&
    rootConfig.platforms.some(name => name === "claude-plugin" || name === "codex-plugin");
  const result = writePlugins(repoRoot, { check: true });
  assert.equal(result.enabled, hasPlugins);
  if (hasPlugins && rootConfig.appSlug === "disposabl") {
    assert.equal(result.claudeEnabled, true);
    assert.equal(result.codexEnabled, true);
    assert.equal(result.slug, "disposabl");
    assert.equal(result.mcpUrl, "https://www.disposabl.dev/mcp");
    assert.ok(result.skills.claude.some(s => s.name === "disposabl-apps"));
    assert.ok(result.skills.codex.some(s => s.name === "disposabl-apps"));
  }
});
