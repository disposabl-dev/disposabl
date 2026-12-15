import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const starter = process.env.DISPOSABL_TEST_STARTER;
const root = starter || resolve(import.meta.dir, "../../..");
const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/pipeline.yml"), "utf8"));
const { web, ota, native, ota_post } = workflow.jobs;
const step = (id) => web.steps.find((s) => s.id === id);
const { planRelease, detectNativeChanges } = await import(
  join(root, "packages/disposabl-kit/scripts/plan-release.ts")
);

const sha256Base64Url = (bytes) => createHash("sha256").update(bytes).digest("base64url");

// Execute the checked-in shell with an isolated PATH and no inherited tokens.
// Fake only the two commands which would deploy or query the remote project.
function run(id, env = {}, project = {}) {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-pipeline-"));
  try {
    for (const command of ["jq", "sed", "tr", "node"]) {
      symlinkSync(Bun.which(command), join(dir, command));
    }
    symlinkSync(join(root, "packages"), join(dir, "packages"));
    writeFileSync(
      join(dir, "disposabl.json"),
      JSON.stringify({
        name: "QA",
        id: "dev.disposabl.qa",
        scheme: "offline-qa",
        ...project,
      }),
    );
    const output = join(dir, "output");
    writeFileSync(output, "");
    if (id === "platforms" || id === "plan") symlinkSync(process.execPath, join(dir, "bun"));
    if (id === "plan") symlinkSync(Bun.which("git"), join(dir, "git"));
    const stubs = `
      function bun() {
        [[ "$*" == "run deploy" ]] || exit 91
        echo "target=$CONVEX_PREVIEW_NAME" >> "$GITHUB_OUTPUT"
      }
      function bunx() {
        [[ "$*" == "convex run "*"--component staticHosting lib:getUrls {}" ]] || exit 92
        echo '{"cloudUrl":"https://qa.invalid","siteUrl":"https://site.invalid"}'
      }
    `;
    const result = Bun.spawnSync(
      [
        "/bin/bash",
        "-eo",
        "pipefail",
        "-c",
        (id === "preview" || id === "production" ? stubs : "") + step(id).run,
      ],
      { cwd: dir, env: { PATH: dir, HOME: dir, GITHUB_OUTPUT: output, ...env } },
    );
    if (result.exitCode) throw new Error(result.stdout.toString() + result.stderr.toString());
    return readFileSync(output, "utf8").trim().split("\n").filter(Boolean);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function createEd25519Key() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const rawBase64 = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
  return { privateKey, publicKey, pem, rawBase64 };
}

async function withRepoAndOta(initialProject, fn) {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-plan-"));
  const routes = new Map();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const entry = routes.get(pathname);
      if (!entry) return new Response("Not Found", { status: 404 });
      return new Response(entry.body, {
        status: entry.status ?? 200,
        headers: { "Content-Type": entry.contentType ?? "application/octet-stream" },
      });
    },
  });

  const git = (args) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: dir,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
    }
    return result.stdout.toString().trim();
  };

  const writeFiles = (files) => {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(dir, relPath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content);
    }
  };

  const commitFiles = (files, message) => {
    writeFiles(files);
    git(["add", "-A"]);
    git(["commit", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };

  const publishLiveManifest = ({
    platform,
    runtime = "2.0",
    appId = initialProject.id,
    commitSha,
    privateKey,
    omitSignature = false,
  }) => {
    const manifestBytes = Buffer.from(
      JSON.stringify({
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        runtimeVersion: runtime,
        ...(platform === "android" ? { applicationId: appId } : { bundleIdentifier: appId }),
        format: `one-${platform}-source-v1`,
        launchAsset: { path: "app.js", hash: "abc", url: "assets/app.js" },
        assets: [],
        metadata: commitSha ? { gitCommit: commitSha } : {},
      }),
    );
    const sig = sign(null, manifestBytes, privateKey);
    const base = `/ota/${platform}/${runtime}`;
    routes.set(`${base}/manifest.json`, { body: manifestBytes, contentType: "application/json" });
    if (!omitSignature) {
      routes.set(`${base}/assets/${sha256Base64Url(manifestBytes)}.sig`, { body: sig });
    }
  };

  try {
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.invalid"]);
    const baseWorkflow = readFileSync(join(root, ".github/workflows/pipeline.yml"), "utf8");
    const basePackageJson =
      JSON.stringify({ name: "qa-app", private: true, devDependencies: { one: "3.9.1", turbo: "2.11.14" } }, null, 2) +
      "\n";
    const baseCommit = commitFiles(
      {
        "package.json": basePackageJson,
        "disposabl.json": JSON.stringify(initialProject, null, 2) + "\n",
        "apps/app/components/Home.tsx": "export function Home() { return null; }\n",
        "apps/app/one.config.ts": "export default {};\n",
        "apps/app/public/app-icon.png": "png-v1",
        "packages/disposabl-kit/one.ts": "export const v = 1;\n",
        ".github/workflows/pipeline.yml": baseWorkflow,
      },
      "Initial release",
    );
    await fn({
      dir,
      siteUrl: server.url.href.replace(/\/$/, ""),
      baseCommit,
      basePackageJson,
      baseWorkflow,
      commitFiles,
      publishLiveManifest,
      routes,
    });
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("same-repo PRs and non-main branch pushes deploy previews with the preview key only", () => {
  expect(step("preview").if).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  expect(step("preview").if).toContain("github.event_name == 'push' && github.ref != 'refs/heads/main'");
  expect(step("preview").env.CONVEX_DEPLOY_KEY).toBe("${{ secrets.CONVEX_DEPLOY_KEY_PREVIEW }}");
  expect(run("preview")).toEqual([]);
  expect(() => run("preview", { CONVEX_DEPLOY_KEY: "prod:qa|fake" })).toThrow(/preview key/);
  for (const [branch, prNumber, slug] of [
    ["Feat/Android-Update", "42", "feat-android-update-42"],
    ["新機能", "42", "preview-42"],
    ["Feat/Android-Update", "", "feat-android-update"],
    ["新機能", "", "preview"],
  ]) {
    expect(
      run("preview", {
        CONVEX_DEPLOY_KEY: "preview:team:project|fake",
        PR_NUMBER: prNumber,
        PREVIEW_BRANCH: branch,
      }),
    ).toEqual(["target=" + slug, "site_url=https://site.invalid", "deployed=true"]);
  }
});

test("copied workflows accept a new project's production key and keep the controller isolated", () => {
  const deploy = (key, repo = "qa-studio/demo") =>
    run("production", { GITHUB_REPOSITORY: repo, CONVEX_DEPLOY_KEY: key });
  expect(deploy("")).toEqual([]);
  const controller = "disposabl-dev/disposabl";
  const controllerKey = "prod:patient-giraffe-483|fake";
  const childKey = "prod:qa-project-123|fake";
  for (const key of ["preview:team:demo|fake", "dev:project|fake", "prod:qa|", controllerKey]) {
    expect(() => deploy(key)).toThrow(/production key/);
  }
  if (starter) {
    expect(() => deploy(controllerKey, controller)).toThrow(/production key/);
  } else {
    expect(() => deploy(childKey, controller)).toThrow(/production key/);
    expect(deploy(controllerKey, controller)).toContain("deployed=true");
  }
  expect(deploy(childKey)).toEqual([
    "target=",
    "convex_url=https://qa.invalid",
    "site_url=https://site.invalid",
    "deployed=true",
  ]);
});

test("only signed Android binaries opt into mobile updates and the public key matches", () => {
  const project = { platforms: ["android"], updates: { runtimeVersion: "2.0" } };
  const signed = { SIGN_ANDROID: "true" };
  expect(run("platforms", {}, project)).toEqual(['native=["android"]']);
  expect(run("platforms", signed, { platforms: ["android"] })).toEqual(['native=["android"]']);
  expect(run("platforms", signed, project)).toEqual(['native=["android"]', "mobile=android", "runtime=2.0"]);
  expect(run("signing")).toEqual([]);
  const { pem, rawBase64 } = createEd25519Key();
  expect(run("signing", { OTA_SIGNING_KEY_PEM: pem })).toEqual(["public_key=" + rawBase64]);
});

test("workflow job names, OTA-first DAG, fallback and release gates match signed delivery fixtures", () => {
  expect(workflow.name).toBe("Pipeline");
  expect(workflow.on.push.branches).toEqual(["**"]);
  expect(workflow.on.workflow_dispatch.inputs.force_native.type).toBe("boolean");
  expect(workflow.on.workflow_dispatch.inputs.force_native.default).toBe(true);
  expect(web.name).toContain("web (PR {0})");
  expect(web.steps.some((s) => s.name?.startsWith("Published web at "))).toBe(true);
  const webCheckout = web.steps.find((s) => s.uses?.startsWith("actions/checkout@"));
  expect(webCheckout.with["fetch-depth"]).toBe("${{ github.ref == 'refs/heads/main' && '0' || '1' }}");

  // Fast OTA-first job runs immediately after web for OTA-eligible mobile platforms.
  expect(ota.name).toContain("format('ota ({0})', needs.web.outputs.ota_first)");
  expect(ota.needs).toBe("web");
  expect(ota.if).toContain("needs.web.outputs.deployed == 'true'");
  expect(ota.if).toContain("needs.web.outputs.public_key != ''");
  expect(ota.if).toContain("needs.web.outputs.ota_first != ''");
  expect(ota.steps.find((s) => s.name === "Sign mobile updates")?.env?.PLATFORMS).toBe(
    "${{ needs.web.outputs.ota_first }}",
  );

  // Native job builds required platforms, or falls back to native_fallback when OTA fails.
  expect(native.name).toBe("native-${{ matrix.platform }}");
  expect(native.needs).toEqual(["web", "ota"]);
  expect(native.if).toContain("!cancelled()");
  expect(native.if).toContain("needs.web.result == 'success'");
  expect(native.if).toContain("needs.web.outputs.deployed == 'true'");
  expect(native.if).toContain("needs.ota.result == 'failure'");
  expect(native.if).toContain("needs.web.outputs.native_fallback");
  expect(native.if).toContain("needs.web.outputs.native_required");
  expect(native.strategy.matrix.platform).toContain("needs.ota.result == 'failure'");
  expect(native.strategy.matrix.platform).toContain("needs.web.outputs.native_fallback");
  expect(native.strategy.matrix.platform).toContain("needs.web.outputs.native_required");
  expect(native.permissions["id-token"]).toBe("write");
  const upload = native.steps.find((s) => s.name === "Upload native builds to Backblaze");
  expect(upload.run).toBe('bun .github/scripts/upload-native.mjs "${{ matrix.platform }}"');
  expect(upload.if).toBeUndefined();
  expect(upload["continue-on-error"]).toBeUndefined();
  expect(upload["working-directory"]).toBeUndefined();
  expect(upload.env).toBeUndefined();

  // Post-native OTA job publishes baseline OTA manifests after required native builds succeed.
  expect(ota_post.name).toContain("format('ota ({0})', needs.web.outputs.ota_post_native)");
  expect(ota_post.needs).toEqual(["web", "native"]);
  expect(ota_post.if).toContain("needs.native.result == 'success'");
  expect(ota_post.if).toContain("needs.web.outputs.ota_post_native != ''");
  expect(ota_post.steps.find((s) => s.name === "Sign mobile updates")?.env?.PLATFORMS).toBe(
    "${{ needs.web.outputs.ota_post_native }}",
  );

  for (const job of [web, ota, native, ota_post]) {
    expect(job.steps.some((s) => /^actions\/(upload|download)-artifact@/.test(s.uses))).toBe(false);
  }
});

test("OTA-first planner skips native mobile builds on JS-only changes when live manifests verify", async () => {
  const project = {
    name: "QA",
    id: "dev.disposabl.qa",
    scheme: "qa",
    platforms: ["web", "android", "ios", "macos"],
    updates: { runtimeVersion: "2.0" },
  };
  const key = createEd25519Key();
  await withRepoAndOta(project, async ({ dir, siteUrl, baseCommit, commitFiles, publishLiveManifest }) => {
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: baseCommit, privateKey: key.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: baseCommit, privateKey: key.privateKey });
    commitFiles(
      {
        "apps/app/components/Home.tsx": "export function Home() { return 'updated'; }\n",
        "disposabl.json": JSON.stringify({ ...project, updates: { runtimeVersion: "2.0", retire: ["ios/1.0"] } }),
      },
      "JS-only update and retire old runtime",
    );

    const plan = await planRelease({
      cwd: dir,
      siteUrl,
      publicKey: key.rawBase64,
      signAndroid: true,
    });
    expect(plan.otaFirst).toEqual(["android", "ios"]);
    expect(plan.nativeRequired).toEqual(["macos"]);
    expect(plan.nativeFallback).toEqual(["android", "ios", "macos"]);
    expect(plan.otaPostNative).toEqual([]);
    expect(plan.decisions.find((d) => d.platform === "android")?.strategy).toBe("ota-only");
    expect(plan.decisions.find((d) => d.platform === "ios")?.strategy).toBe("ota-only");
    expect(plan.decisions.find((d) => d.platform === "macos")?.strategy).toBe("native-only");
  });
});

test("OTA-first planner requires native builds on first deploy, runtimeVersion bump, key rotation, and force_native", async () => {
  const project = {
    name: "QA",
    id: "dev.disposabl.qa",
    scheme: "qa",
    platforms: ["web", "android", "ios"],
    updates: { runtimeVersion: "2.0" },
  };
  const keyA = createEd25519Key();
  const keyB = createEd25519Key();

  await withRepoAndOta(project, async ({ dir, siteUrl, baseCommit, commitFiles, publishLiveManifest }) => {
    // 1. First deploy: no live manifests exist (404).
    const firstDeploy = await planRelease({
      cwd: dir,
      siteUrl,
      publicKey: keyA.rawBase64,
      signAndroid: true,
    });
    expect(firstDeploy.otaFirst).toEqual([]);
    expect(firstDeploy.nativeRequired).toEqual(["android", "ios"]);
    expect(firstDeploy.otaPostNative).toEqual(["android", "ios"]);
    expect(firstDeploy.decisions[0].reason).toContain("No live OTA manifest");

    // 2. Publish live manifests for runtime 2.0 with keyA, then test key rotation (keyB).
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: baseCommit, privateKey: keyA.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: baseCommit, privateKey: keyA.privateKey });

    const rotatedKey = await planRelease({
      cwd: dir,
      siteUrl,
      publicKey: keyB.rawBase64,
      signAndroid: true,
    });
    expect(rotatedKey.otaFirst).toEqual([]);
    expect(rotatedKey.nativeRequired).toEqual(["android", "ios"]);
    expect(rotatedKey.otaPostNative).toEqual(["android", "ios"]);
    expect(rotatedKey.decisions[0].reason).toContain("OTA signing key changed");

    // 3. Explicit force_native via workflow_dispatch overrides OTA-only.
    const forced = await planRelease({
      cwd: dir,
      siteUrl,
      publicKey: keyA.rawBase64,
      signAndroid: true,
      forceNative: true,
    });
    expect(forced.otaFirst).toEqual([]);
    expect(forced.nativeRequired).toEqual(["android", "ios"]);
    expect(forced.otaPostNative).toEqual(["android", "ios"]);
    expect(forced.decisions[0].reason).toContain("workflow_dispatch");

    // 4. Bump updates.runtimeVersion to 3.0 -> no live manifest for 3.0.
    commitFiles(
      { "disposabl.json": JSON.stringify({ ...project, updates: { runtimeVersion: "3.0" } }, null, 2) + "\n" },
      "Bump runtimeVersion to 3.0",
    );
    const bumped = await planRelease({
      cwd: dir,
      siteUrl,
      publicKey: keyA.rawBase64,
      signAndroid: true,
    });
    expect(bumped.otaFirst).toEqual([]);
    expect(bumped.nativeRequired).toEqual(["android", "ios"]);
    expect(bumped.otaPostNative).toEqual(["android", "ios"]);
    expect(bumped.decisions[0].reason).toContain("android/3.0");
  });
});

test("OTA-first planner requires native builds when OTA is disabled or secrets are missing", async () => {
  const project = {
    name: "QA",
    id: "dev.disposabl.qa",
    scheme: "qa",
    platforms: ["web", "android", "ios", "macos"],
    updates: { runtimeVersion: "2.0" },
  };
  const key = createEd25519Key();

  await withRepoAndOta(project, async ({ dir, siteUrl, baseCommit, publishLiveManifest }) => {
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: baseCommit, privateKey: key.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: baseCommit, privateKey: key.privateKey });

    // Missing OTA signing key -> both mobile platforms build natively without OTA.
    const noOtaKey = await planRelease({ cwd: dir, siteUrl, publicKey: undefined, signAndroid: true });
    expect(noOtaKey.otaFirst).toEqual([]);
    expect(noOtaKey.otaPostNative).toEqual([]);
    expect(noOtaKey.nativeRequired).toEqual(["android", "ios", "macos"]);

    // Unsigned Android (debug APK) -> Android builds natively, iOS still takes fast OTA-only!
    const debugAndroid = await planRelease({ cwd: dir, siteUrl, publicKey: key.rawBase64, signAndroid: false });
    expect(debugAndroid.otaFirst).toEqual(["ios"]);
    expect(debugAndroid.nativeRequired).toEqual(["android", "macos"]);
    expect(debugAndroid.nativeFallback).toEqual(["android", "ios", "macos"]);
    expect(debugAndroid.otaPostNative).toEqual([]);

    // Omitting project.updates disables OTA completely.
    const updatesDisabled = await planRelease({
      cwd: dir,
      project: { name: "QA", id: "dev.disposabl.qa", scheme: "qa", platforms: ["web", "android", "ios"] },
      siteUrl,
      publicKey: key.rawBase64,
      signAndroid: true,
    });
    expect(updatesDisabled.otaFirst).toEqual([]);
    expect(updatesDisabled.otaPostNative).toEqual([]);
    expect(updatesDisabled.nativeRequired).toEqual(["android", "ios"]);
  });
});

test("OTA-first planner scopes native file changes and detects icon, config, manifest, and One CLI changes", async () => {
  const project = {
    name: "QA",
    id: "dev.disposabl.qa",
    scheme: "qa",
    platforms: ["web", "android", "ios"],
    updates: { runtimeVersion: "2.0" },
  };
  const key = createEd25519Key();

  await withRepoAndOta(
    project,
    async ({ dir, siteUrl, baseCommit, basePackageJson, baseWorkflow, commitFiles, publishLiveManifest }) => {
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: baseCommit, privateKey: key.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: baseCommit, privateKey: key.privateKey });

    // 1. iOS-only native file change -> Android stays OTA-only, iOS requires native + post-native OTA.
    const iosCommit = commitFiles(
      { "apps/app/native/ios/Entitlements.plist": "<plist/>" },
      "Add iOS entitlements",
    );
    const iosOnly = await planRelease({ cwd: dir, siteUrl, publicKey: key.rawBase64, signAndroid: true });
    expect(iosOnly.otaFirst).toEqual(["android"]);
    expect(iosOnly.nativeRequired).toEqual(["ios"]);
    expect(iosOnly.nativeFallback).toEqual(["android", "ios"]);
    expect(iosOnly.otaPostNative).toEqual(["ios"]);
    expect(iosOnly.decisions.find((d) => d.platform === "ios")?.reason).toContain("apps/app/native/ios/Entitlements.plist");

    // Advance live baseline to iosCommit and change app-icon.png -> both platforms require native.
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: iosCommit, privateKey: key.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: iosCommit, privateKey: key.privateKey });
    const iconCommit = commitFiles({ "apps/app/public/app-icon.png": "png-v2" }, "Update app icon");
    const iconChange = await planRelease({ cwd: dir, siteUrl, publicKey: key.rawBase64, signAndroid: true });
    expect(iconChange.otaFirst).toEqual([]);
    expect(iconChange.nativeRequired).toEqual(["android", "ios"]);
    expect(iconChange.otaPostNative).toEqual(["android", "ios"]);

    // Advance live baseline and bump a non-One devDependency in package.json -> stays OTA-only.
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: iconCommit, privateKey: key.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: iconCommit, privateKey: key.privateKey });
    const turboCommit = commitFiles(
      { "package.json": basePackageJson.replace('"2.11.14"', '"2.12.0"') },
      "Bump turbo version",
    );
    const turboBump = await planRelease({ cwd: dir, siteUrl, publicKey: key.rawBase64, signAndroid: true });
    expect(turboBump.otaFirst).toEqual(["android", "ios"]);
    expect(turboBump.nativeRequired).toEqual([]);

    // Advance live baseline and bump "one" devDependency in package.json -> both platforms require native.
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: turboCommit, privateKey: key.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: turboCommit, privateKey: key.privateKey });
    const oneCommit = commitFiles(
      { "package.json": basePackageJson.replace('"3.9.1"', '"3.10.0"') },
      "Bump One devDependency version",
    );
    const oneBump = await planRelease({ cwd: dir, siteUrl, publicKey: key.rawBase64, signAndroid: true });
    expect(oneBump.otaFirst).toEqual([]);
    expect(oneBump.nativeRequired).toEqual(["android", "ios"]);
    expect(oneBump.decisions[0].reason).toContain("package.json (one)");

    // Advance live baseline and change native build config in pipeline.yml -> both platforms require native.
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: oneCommit, privateKey: key.privateKey });
    publishLiveManifest({ platform: "ios", runtime: "2.0", commitSha: oneCommit, privateKey: key.privateKey });
    commitFiles(
      { ".github/workflows/pipeline.yml": baseWorkflow.replace("build-tools;37.0.0", "build-tools;38.0.0") },
      "Bump Android build tools",
    );
    const workflowBump = await planRelease({ cwd: dir, siteUrl, publicKey: key.rawBase64, signAndroid: true });
    expect(workflowBump.otaFirst).toEqual([]);
    expect(workflowBump.nativeRequired).toEqual(["android", "ios"]);
    expect(workflowBump.decisions[0].reason).toContain("pipeline.yml");

    // Unknown deployed commit SHA (e.g. rewritten history) -> conservatively requires native.
    publishLiveManifest({
      platform: "android",
      runtime: "2.0",
      commitSha: "f".repeat(40),
      privateKey: key.privateKey,
    });
    const missingSha = await planRelease({ cwd: dir, siteUrl, publicKey: key.rawBase64, signAndroid: true });
    expect(missingSha.decisions.find((d) => d.platform === "android")?.reason).toContain("not found in git history");
    },
  );
});

test("detectNativeChanges distinguishes native-affecting files from JS-only and macOS-only changes", () => {
  const headProject = {
    name: "QA",
    id: "dev.disposabl.qa",
    scheme: "qa",
    platforms: ["web", "android", "ios", "macos"],
    updates: { runtimeVersion: "2.0" },
  };
  expect(
    detectNativeChanges({
      platform: "android",
      changedFiles: [
        "apps/app/components/Home.tsx",
        "apps/app/native/macos/Info.plist",
        "apps/app/native/ios/App.swift",
        "packages/backend/convex/users.ts",
      ],
      headProject,
    }),
  ).toEqual([]);

  expect(
    detectNativeChanges({
      platform: "android",
      changedFiles: ["disposabl.json"],
      baseManifestText: JSON.stringify({ ...headProject, name: "Old Name" }),
      headProject,
    }),
  ).toEqual(["disposabl.json (name)"]);

  expect(
    detectNativeChanges({
      platform: "ios",
      changedFiles: ["apps/app/one.config.ts", "packages/disposabl-kit/one.ts"],
      headProject,
    }),
  ).toEqual(["apps/app/one.config.ts", "packages/disposabl-kit/one.ts"]);
});

test("the checked-in plan step writes GitHub outputs and a step summary", async () => {
  const project = {
    name: "QA",
    id: "dev.disposabl.qa",
    scheme: "qa",
    platforms: ["web", "android", "ios", "macos"],
    updates: { runtimeVersion: "2.0" },
  };
  const key = createEd25519Key();
  await withRepoAndOta(project, async ({ dir, siteUrl, baseCommit, publishLiveManifest }) => {
    publishLiveManifest({ platform: "android", runtime: "2.0", commitSha: baseCommit, privateKey: key.privateKey });
    mkdirSync(join(dir, "packages/disposabl-kit/scripts"), { recursive: true });
    symlinkSync(
      join(root, "packages/disposabl-kit/scripts/plan-release.ts"),
      join(dir, "packages/disposabl-kit/scripts/plan-release.ts"),
    );
    const output = join(dir, "github-output");
    const summary = join(dir, "github-summary");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    const child = Bun.spawn(["/bin/bash", "-eo", "pipefail", "-c", step("plan").run], {
      cwd: dir,
      env: {
        PATH: `${dirname(process.execPath)}:${dirname(Bun.which("git"))}:/usr/bin:/bin`,
        HOME: dir,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        CONVEX_SITE_URL: siteUrl,
        ONE_UPDATES_PUBLIC_KEY: key.rawBase64,
        SIGN_ANDROID: "true",
        FORCE_NATIVE: "false",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (exitCode !== 0) {
      throw new Error(stdout + stderr);
    }
    expect(readFileSync(output, "utf8").trim().split("\n")).toEqual([
      'native_required=["ios","macos"]',
      'native_fallback=["android","ios","macos"]',
      "ota_first=android",
      "ota_post_native=ios",
    ]);
    const summaryText = readFileSync(summary, "utf8");
    expect(summaryText).toContain("Mobile & Native Delivery Plan");
    expect(summaryText).toContain("OTA-only (skip native)");
    expect(summaryText).toContain("Native build + OTA");
    expect(summaryText).toContain("No live OTA manifest for ios/2.0");
  });
});
