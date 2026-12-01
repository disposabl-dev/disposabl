import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { list } from "tar";
import { parseDocument } from "yaml";

const exec = promisify(execFile);
const packageDir = import.meta.dirname;
const appId = "00000000-0000-4000-8000-000000000001";
const appUrl = "https://exact-demo.disposabl.xyz";
const repositoryUrl = "https://github.com/example/exact-demo.git";
const links = {
  github: "https://github.com/login/oauth/authorize?state=test",
  convex: "https://dashboard.convex.dev/oauth/authorize/team?state=test",
};
const fields = { appSlug: { type: "string" }, appName: { type: "string" } };
const contract = {
  paths: {
    ...Object.fromEntries(Object.keys(links).flatMap(provider => [
      ["/api/connections/" + provider + "/status", { get: {} }],
      ["/api/connections/" + provider + "/connect", { post: {} }],
    ])),
    "/api/apps/create": { post: { requestBody: { content: {
      "application/json": { schema: { type: "object", properties: fields, required: Object.keys(fields) } },
    } } } },
  },
};

test("the packed generator defaults to web and CLI and preserves selections through provider setup", async t => {
  const work = await mkdtemp(join(tmpdir(), "create-disposabl-app-test-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const archive = join(work, "generator.tgz");
  execFileSync("bun", ["pm", "pack", "--ignore-scripts", "--filename", archive], { cwd: packageDir });
  const files = new Set();
  await list({ file: archive, onReadEntry: entry => files.add(entry.path) });
  assert.ok(files.has("package/template.tar.gz"));
  assert.ok(files.has("package/platform-config.mjs"));
  assert.ok(!files.has("package/build.mjs"));
  assert.ok(!files.has("package/bun.lock"));
  execFileSync("bun", ["add", "--ignore-scripts", archive], { cwd: work });
  const packed = JSON.parse(await readFile(join(work, "node_modules/create-disposabl-app/package.json"), "utf8"));
  const repository = "https://github.com/disposabl-dev/create-disposabl-app";
  assert.equal(packed.dependencies["@disposabl/cli"], undefined);
  assert.equal(packed.repository.url, `git+${repository}.git`);
  assert.equal(packed.repository.directory, "packages/create-disposabl-app");
  assert.equal(packed.homepage, `${repository}/tree/main/packages/create-disposabl-app#readme`);
  assert.equal(packed.bugs.url, `${repository}/issues`);

  const cli = join(work, "node_modules/create-disposabl-app/index.mjs");
  const scaffold = (name, flags, env = {}) =>
    exec(process.execPath, [cli, name, ...flags], { cwd: work, env: { ...process.env, ...env } });
  const directory = join(work, "exact-demo");
  const read = file => readFile(join(directory, file), "utf8");
  const config = async () => JSON.parse(await read("disposabl.json"));

  const connected = { github: false, convex: false };
  let failCreate = true;
  let created = false;
  let holdGitHubStatus;
  let rejectSandbox = false;
  const calls = [];
  const credentials = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    response.setHeader("Content-Type", "application/json");
    const send = value => response.end(JSON.stringify(value));
    if (url.pathname === "/openapi.json") return send(contract);
    calls.push(url.pathname);
    credentials.push(request.headers.authorization);
    if (url.pathname === "/api/users/current") {
      if (rejectSandbox && request.headers.authorization?.startsWith("Bearer dsp_sandbox_")) {
        response.statusCode = 401;
        return send({ error: "unauthorized" });
      }
      return send({ id: "fake-user" });
    }
    const connection = /^\/api\/connections\/(github|convex)\/(status|connect)$/.exec(url.pathname);
    if (connection) {
      const [, provider, command] = connection;
      if (provider === "github" && command === "status" && holdGitHubStatus) {
        holdGitHubStatus();
        return;
      }
      if (command === "status") return send({ connected: connected[provider] });
      let body = "";
      for await (const chunk of request) body += chunk;
      if (request.method !== "POST" || request.headers["content-type"] !== "application/json" || body !== "{}") {
        response.statusCode = 415;
        return send({ error: "expected_json_body" });
      }
      return send({ url: links[provider] });
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    if (url.pathname !== "/api/apps/create" || !connected.github || !connected.convex ||
        input.appSlug !== "exact-demo" || input.appName !== "Exact Demo") {
      response.statusCode = 400;
      return send({ error: "Expected both connections and the app slug and name" });
    }
    if (failCreate) {
      response.statusCode = 503;
      return send({ error: "Temporary test failure" });
    }
    created = true;
    return send({ appId, appSlug: input.appSlug, url: appUrl, githubOwner: "example", githubRepoName: "exact-demo" });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const env = {
    DISPOSABL_API_ORIGIN: `http://127.0.0.1:${server.address().port}`,
    DISPOSABL_API_KEY: "fixture-key",
    DISPOSABL_CONFIG_DIR: join(work, "cli-config"),
    DO_NOT_TRACK: "1",
  };

  const selected = { platforms: ["web", "android", "ios", "mcp"], features: ["authentication", "payments"] };
  await assert.rejects(scaffold("exact-demo", [
    "--platforms", selected.platforms.join(","), "--features", selected.features.join(","),
  ], env), error => error.stdout.includes(links.github) && error.stderr.includes("exact-demo --resume"));
  assert.deepEqual((await config()).platforms, selected.platforms);
  assert.deepEqual((await config()).features, selected.features);
  for (const name of ["gradle.lockfile", "gradle-verification.xml"]) {
    assert.equal(await read(`apps/apps/${name}`), await readFile(join(packageDir, `../../apps/apps/${name}`), "utf8"));
  }
  assert.equal((await config()).appSlug, undefined);
  assert.equal(JSON.parse(await read("package.json")).devDependencies["@disposabl/cli"], "latest");
  await assert.rejects(access(join(directory, "packages/cli")), { code: "ENOENT" });
  const appCli = join(directory, "node_modules/.bin/disposabl");
  const { version } = JSON.parse(await read("node_modules/@disposabl/cli/package.json"));
  assert.equal((await exec(appCli, ["--version"], { cwd: directory })).stdout.trim(), version);
  const cliLock = await read("bun.lock");
  for (const script of ["dev.mjs", "dev-web.mjs", "exact.mjs"]) await access(join(directory, "scripts", script));

  connected.github = true;
  await assert.rejects(scaffold("exact-demo", ["--resume"], env),
    error => error.stdout.includes(links.convex) && error.stderr.includes("exact-demo --resume"));
  assert.equal((await config()).appSlug, undefined);
  assert.equal(created, false);
  assert.deepEqual(calls, [
    "/api/users/current", "/api/connections/github/status", "/api/connections/github/connect",
    "/api/users/current", "/api/connections/github/status", "/api/connections/convex/status", "/api/connections/convex/connect",
  ]);

  const appConfig = JSON.parse(await read("apps/apps/app.json"));
  assert.equal(appConfig.name, "exact-demo");
  appConfig.name = "Exact Demo";
  await writeFile(join(directory, "apps/apps/app.json"), JSON.stringify(appConfig));
  connected.convex = true;
  const checking = new Promise(resolve => { holdGitHubStatus = resolve; });
  const interrupted = scaffold("exact-demo", ["--resume"], env);
  const interruptedResult = assert.rejects(interrupted,
    error => error.code === 130 && error.stderr.includes("exact-demo --resume"));
  await checking;
  interrupted.child.kill("SIGINT");
  await interruptedResult;
  holdGitHubStatus = undefined;
  assert.equal((await config()).appSlug, undefined);

  await assert.rejects(scaffold("exact-demo", ["--resume"], env), /exact-demo --resume/);
  assert.equal((await config()).appSlug, undefined);
  failCreate = false;
  const result = await scaffold("exact-demo", ["--resume"], env);
  assert.match(result.stdout, /App slug saved in disposabl.json/);
  assert.equal(await read("bun.lock"), cliLock);
  assert.equal((await config()).appSlug, "exact-demo");
  assert.equal((await config()).appId, undefined);
  assert.equal((await config()).apiOrigin, appUrl);
  assert.equal(created, true);
  const callsBeforeRejectedOrigin = calls.length;
  await assert.rejects(scaffold("exact-demo", ["--resume"], {
    ...env, DISPOSABL_API_ORIGIN: "http://127.0.0.1:1",
  }), /Set DISPOSABL_API_ORIGIN/);
  assert.equal(calls.length, callsBeforeRejectedOrigin);
  assert.deepEqual((await config()).platforms, selected.platforms);
  assert.deepEqual((await config()).features, selected.features);
  const mobile = execFileSync("bun", ["--print", 'JSON.stringify((await import("./packages/disposabl-kit/server/platform.ts")).platform.mobile)'], {
    cwd: directory, encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(mobile).sort(), ["android", "ios"]);
  assert.equal(execFileSync("git", ["remote", "get-url", "origin"], { cwd: directory, encoding: "utf8" }).trim(), repositoryUrl);
  for (const file of ["packages/backend/.env.local", "apps/apps/.env.local"]) {
    await assert.rejects(access(join(directory, file)), { code: "ENOENT" });
  }

  const generatedSchema = await read("packages/backend/convex/schema.ts");
  assert.deepEqual([...generatedSchema.matchAll(/^\s*(\w+): defineTable\(/gm)].map(match => match[1]), ["users"]);
  assert.doesNotMatch(await read("apps/apps/app.contract"), /counter|convex-count|convex-increment/);
  assert.doesNotMatch(await read("apps/apps/app.ts"), /counter:/);
  assert.match(await read("apps/apps/app.contract"), /mcpConsent\.userCode/);
  assert.match(await read("apps/apps/assets/platform-web.js"), /Object\.entries\(\{ request, decision, userCode \}\)/);
  assert.equal(await read("packages/bun.lock"), await readFile(join(packageDir, "../bun.lock"), "utf8"));

  const app = JSON.parse(await read("apps/apps/app.json"));
  assert.equal(app.name, "Exact Demo");
  assert.match(app.host.web.head[0].script.src, /^\/assets\/platform-web\.js\?v=\d+$/);
  assert.match(app.host.android.id, /^dev\.disposabl\.app\.a[a-z0-9]+$/);
  assert.equal(app.app.id, app.host.android.id);
  for (const source of ["apps/apps/auth.ts", "packages/disposabl-kit/server/authSettings.ts"]) {
    assert.ok((await read(source)).includes(app.app.id + ":/oauth/google"));
  }

  const git = (...args) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  const sshOrigin = "git@github.com:Example/exact-demo.git";
  git("remote", "set-url", "origin", sshOrigin);
  const edited = { ...await config(), platforms: ["api", "claude-plugin", "codex-plugin"], features: ["authentication"] };
  await writeFile(join(directory, "disposabl.json"), JSON.stringify(edited));
  await scaffold("exact-demo", ["--resume"], env);
  assert.deepEqual(await config(), edited);
  assert.equal(git("config", "--get", "remote.origin.url"), sshOrigin);
  assert.equal((await config()).appSlug, "exact-demo");
  const claudeMcp = JSON.parse(await read("plugins/claude-code/exact-demo/.mcp.json"));
  assert.deepEqual(claudeMcp, { mcpServers: { "exact-demo": { type: "http", url: `${appUrl}/mcp` } } });
  const codexMcp = JSON.parse(await read("plugins/codex/exact-demo/.mcp.json"));
  assert.deepEqual(codexMcp, { mcpServers: { "exact-demo": { type: "http", url: `${appUrl}/mcp` } } });
  assert.equal(JSON.parse(await read(".claude-plugin/marketplace.json")).name, "exact-demo");
  assert.equal(JSON.parse(await read(".agents/plugins/marketplace.json")).name, "exact-demo");

  const appEnv = join(directory, "packages/backend/.env.local");
  await writeFile(appEnv, "CONVEX_SITE_URL=http://127.0.0.1:1\n");
  const serviceCli = (...args) => exec(appCli, args, {
    cwd: directory, env: { ...process.env, ...env, DISPOSABL_API_ORIGIN: "" },
  });
  const provider = await serviceCli("connections", "github", "status");
  assert.deepEqual(JSON.parse(provider.stdout), { connected: true });
  const account = await serviceCli("--service", "login", "status");
  assert.deepEqual(JSON.parse(account.stdout).currentUser, { id: "fake-user" });
  await assert.rejects(serviceCli("status"));
  await rm(appEnv);

  const sandboxToken = `dsp_sandbox_${"f".repeat(64)}`;
  const sandboxFixture = join(work, "sandbox-fixture.mjs");
  await writeFile(sandboxFixture, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const readFileSync = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (file === "/dev/shm/disposabl/session.json") return process.env.TEST_SANDBOX_SESSION;
      return readFileSync(file, ...args);
    };
    syncBuiltinESMExports();
  `);
  const session = { origin: env.DISPOSABL_API_ORIGIN, token: sandboxToken, expiresAt: Date.now() + 300_000 };
  const managed = {
    ...env,
    DISPOSABL_API_ORIGIN: "http://127.0.0.1:1",
    DISPOSABL_SANDBOX_ORIGIN: session.origin,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${sandboxFixture}`].filter(Boolean).join(" "),
    TEST_SANDBOX_SESSION: JSON.stringify(session),
  };
  const runCli = (args, overrides = {}) => exec(appCli, args, {
    cwd: directory, env: { ...process.env, ...managed, ...overrides },
  });
  const status = await runCli(["login", "status"]);
  assert.deepEqual(JSON.parse(status.stdout).currentUser, { id: "fake-user" });
  assert.equal(credentials.at(-1), `Bearer ${sandboxToken}`);
  const beforeManagedSetup = calls.length;
  await scaffold("exact-demo", ["--resume"], managed);
  assert.deepEqual(calls.slice(beforeManagedSetup), [
    "/api/users/current", "/api/connections/github/status", "/api/connections/convex/status", "/api/apps/create",
  ]);
  assert.ok(credentials.slice(beforeManagedSetup).every(token => token === `Bearer ${sandboxToken}`));

  rejectSandbox = true;
  await assert.rejects(runCli(["login", "--no-browser"]), /Disposabl session unavailable in Boat/);
  rejectSandbox = false;

  const beforeExpired = calls.length;
  const expired = { TEST_SANDBOX_SESSION: JSON.stringify({ ...session, expiresAt: Date.now() - 1 }) };
  await assert.rejects(runCli(["login", "status"], expired), /Disposabl session unavailable in Boat/);
  await assert.rejects(runCli(["login", "--no-browser"], expired), /Disposabl session unavailable in Boat/);
  await assert.rejects(scaffold("exact-demo", ["--resume"], { ...managed, ...expired }), /Disposabl session unavailable in Boat/);
  assert.equal(calls.length, beforeExpired);

  const deploy = parseDocument(await read(".github/workflows/deploy.yml"));
  assert.deepEqual(deploy.errors, []);
  assert.deepEqual(deploy.getIn(["on", "push", "branches"], true).toJSON(), ["main"]);
  assert.equal(deploy.hasIn(["on", "pull_request"]), true);
  assert.equal(deploy.hasIn(["jobs", "publish"]), false);
  assert.equal(deploy.getIn(["jobs", "deploy", "uses"]), "disposabl-dev/create-disposabl-app/.github/workflows/deploy.yml@main");
  assert.equal(deploy.getIn(["jobs", "deploy", "permissions", "contents"]), "write");
  assert.equal(deploy.getIn(["jobs", "deploy", "permissions", "id-token"]), "write");
  const submit = parseDocument(await read(".github/workflows/submit-plugins.yml"));
  assert.deepEqual(submit.errors, []);
  assert.equal(submit.getIn(["jobs", "submit", "uses"]), "disposabl-dev/create-disposabl-app/.github/workflows/submit-plugins.yml@main");
  for (const file of [".github/workflows/refresh.yml", ".github/ci/boat.sh", ".github/ci/cache-build.sh", ".github/ci/android-key.sh"]) {
    await assert.rejects(access(join(directory, file)), { code: "ENOENT" });
  }
  await access(join(directory, "apps/apps/.gitignore"));

  const priorCalls = calls.length;
  await exec("npx", ["--yes", "--package", archive, "--", "create-disposabl-app", "offline-app", "--skip-setup"], {
    cwd: work, env: { ...process.env, ...env },
  });
  assert.equal(calls.length, priorCalls);
  const offline = JSON.parse(await readFile(join(work, "offline-app/disposabl.json"), "utf8"));
  assert.deepEqual(offline, { platforms: ["web", "cli"], features: ["authentication"] });
  await scaffold("headless-app", ["--skip-setup", "--platforms", "mcp,cli", "--features", ""], env);
  const headless = JSON.parse(await readFile(join(work, "headless-app/disposabl.json"), "utf8"));
  assert.deepEqual(headless, { platforms: ["web", "mcp", "cli"], features: [] });
  await scaffold("web-only-app", ["--skip-setup", "--platforms", "none", "--features", ""], env);
  const webOnly = JSON.parse(await readFile(join(work, "web-only-app/disposabl.json"), "utf8"));
  assert.deepEqual(webOnly, { platforms: ["web"], features: [] });
  await scaffold("plugin-app", ["--skip-setup", "--platforms", "claude-plugin,codex-plugin", "--features", "authentication"], env);
  const pluginConfig = JSON.parse(await readFile(join(work, "plugin-app/disposabl.json"), "utf8"));
  assert.deepEqual(pluginConfig, { platforms: ["web", "claude-plugin", "codex-plugin", "mcp"], features: ["authentication"] });
  await scaffold("claude-only-app", ["--skip-setup", "--platforms", "claude-plugin", "--features", ""], env);
  const claudeOnly = JSON.parse(await readFile(join(work, "claude-only-app/disposabl.json"), "utf8"));
  assert.deepEqual(claudeOnly, { platforms: ["web", "claude-plugin", "mcp"], features: [] });
  await scaffold("desktop-app", ["--skip-setup", "--platforms", "linux,windows", "--features", ""], env);
  const desktopConfig = JSON.parse(await readFile(join(work, "desktop-app/disposabl.json"), "utf8"));
  assert.deepEqual(desktopConfig, { platforms: ["web", "linux", "windows"], features: [] });
  await assert.rejects(scaffold("invalid-app", ["--skip-setup", "--features", "payments"], env), /payments requires authentication/);
  await assert.rejects(access(join(work, "invalid-app")), { code: "ENOENT" });
  await assert.rejects(scaffold("offline-app", ["--skip-setup"], env), /EEXIST/);

  const offlineApp = join(work, "offline-app");
  for (const path of [".agents/skills/.gitkeep", ".claude/skills/.gitkeep"]) {
    assert.equal(await readFile(join(offlineApp, path), "utf8"), "");
    execFileSync("git", ["add", "--dry-run", "--", path], { cwd: offlineApp });
  }
  await assert.rejects(access(join(offlineApp, "packages/skills")), { code: "ENOENT" });
});
