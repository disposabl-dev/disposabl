import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { choices, normalizeOptions } from "./options.mjs";
import { createStarter } from "./starter.mjs";

const dir = mkdtempSync(join(tmpdir(), "create-disposabl-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const read = path => readFileSync(join(dir, path), "utf8");
const run = (cmd, args, cwd = dir) => execFileSync(cmd, args, { cwd, encoding: "utf8" });
const [pkg] = JSON.parse(run("npm", [
  "pack", "--workspaces=false", "--ignore-scripts", "--json", "--pack-destination", dir,
], import.meta.dirname));
run("npm", ["install", "--prefix", dir, "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "./" + pkg.filename]);
const cli = join(dir, "node_modules/.bin/create-disposabl-app");

test("the tarball contains only the CLI and approved app assets", () => {
  assert.deepEqual(pkg.files.map(f => f.path).sort(), [
    "README.md", "assets.json", "deploy.mjs", "index.mjs", "options.mjs", "package.json", "starter.mjs", "templates.json",
  ]);
  assert.equal(run(cli, ["--version"]).trim(), pkg.version);
  assert.match(run(cli, ["--help"]), /One and Convex/);
});

test("invalid input fails before writing any files", () => {
  const before = readdirSync(dir);
  for (const args of [[], ["."], ["../bad"], ["a", "b"], ["app", "--platforms", "windows"],
    ["app", "--features", "typo"], ["app", "--unknown"]]) {
    assert.equal(spawnSync(cli, [...args, "--no-install"], { cwd: dir }).status, 1);
  }
  assert.deepEqual(readdirSync(dir), before);
});

test("normalization is shared with managed provisioning", () => {
  assert.deepEqual(normalizeOptions(), { platforms: ["web"], features: ["authentication"] });
  for (const platform of ["api", "mcp"]) {
    assert.deepEqual(normalizeOptions({ platforms: [platform, platform], features: [] }),
      { platforms: ["web", platform], features: ["authentication"] });
  }
  assert.deepEqual(normalizeOptions({ features: ["payments"] }).features, choices.features);
  assert.throws(() => createStarter({ name: "Bad", slug: "../bad" }));
  const name = 'Hello "world" \n</main>';
  const app = createStarter({ name, slug: "hello-world" });
  assert.ok(app["routes/index.tsx"].includes(JSON.stringify(name)));
});

for (const [name, flags, selection] of [
  ["public-app", ["--features", ""], { features: [] }],
  ["default-app", [], {}],
  ["all-app", ["--platforms", choices.platforms.join(","), "--features", "payments"], choices],
]) {
  test("packed CLI generates " + name, () => {
    const install = process.env.CHECK_ONE === "1";
    const cwd = join(dir, name);
    run(cli, [name, "-y", ...flags, ...(install ? [] : ["--no-install"])]);
    const config = normalizeOptions(selection);
    const app = createStarter({ name, slug: name, ...selection });
    for (const [path, body] of Object.entries(app)) assert.equal(read(name + "/" + path), body);
    assert.deepEqual(JSON.parse(app["disposabl.json"]), config);
    const deps = JSON.parse(app["package.json"]).dependencies;
    assert.equal(Boolean(deps["@convex-dev/auth"]), config.features.includes("authentication"));
    assert.equal(Boolean(deps["autumn-js"]), config.features.includes("payments"));
    assert.equal(Boolean(deps["@convex-dev/mcp"]), config.platforms.includes("mcp"));
    assert.doesNotMatch(Object.values(app).join("\n"), /\.convex\.cloud|\.convex\.site|BOAT_API_KEY|@convex-dev\/agent|\bexact\b/i);
    assert.match(read(name + "/.github/workflows/deploy.yml"), /CONVEX_DEPLOY_KEY_PREVIEW/);
    assert.match(read(name + "/scripts/deploy.sh"), /one export/);
    for (const agent of [".agents", ".claude"]) {
      assert.match(read(name + "/" + agent + "/skills/disposabl/SKILL.md"), /name: disposabl/);
    }
    assert.equal(spawnSync(cli, [name, "--no-install"], { cwd: dir }).status, 1);
    assert.equal(read(name + "/disposabl.json"), app["disposabl.json"]);
    if (install) {
      for (const command of ["check", "test", "export"]) run("one", [command], cwd);
      if (config.platforms.includes("ios")) run("one", ["test", "--platform", "ios"], cwd);
    }
  });
}
