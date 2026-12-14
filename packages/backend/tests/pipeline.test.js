import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const starter = process.env.DISPOSABL_TEST_STARTER;
const root = starter || resolve(import.meta.dir, "../../..");
const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/pipeline.yml"), "utf8"));
const { web, native, ota } = workflow.jobs;
const step = (id) => web.steps.find((s) => s.id === id);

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
    if (id === "platforms") symlinkSync(process.execPath, join(dir, "bun"));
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
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const raw = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  expect(run("signing", { OTA_SIGNING_KEY_PEM: pem })).toEqual(["public_key=" + raw.toString("base64")]);
});

test("workflow job names and release gates match signed delivery fixtures", () => {
  expect(workflow.name).toBe("Pipeline");
  expect(workflow.on.push.branches).toEqual(["**"]);
  expect(web.name).toContain("web (PR {0})");
  expect(web.steps.some((s) => s.name?.startsWith("Published web at "))).toBe(true);
  expect(native.name).toBe("native-${{ matrix.platform }}");
  expect(native.needs).toBe("web");
  expect(native.if).toContain("needs.web.outputs.deployed == 'true'");
  expect(native.permissions["id-token"]).toBe("write");
  const upload = native.steps.find((s) => s.name === "Upload native builds to Backblaze");
  expect(upload.run).toBe('bun .github/scripts/upload-native.mjs "${{ matrix.platform }}"');
  expect(upload.if).toBeUndefined();
  expect(upload["continue-on-error"]).toBeUndefined();
  for (const job of [web, native, ota]) {
    expect(job.steps.some((step) => /^actions\/(upload|download)-artifact@/.test(step.uses))).toBe(false);
  }
  expect(upload["working-directory"]).toBeUndefined();
  expect(upload.env).toBeUndefined();
  expect(ota.name).toBe("ota (${{ needs.web.outputs.mobile }})");
  expect(ota.needs).toEqual(["web", "native"]);
  expect(ota.if).toContain("needs.web.outputs.public_key != ''");
});
