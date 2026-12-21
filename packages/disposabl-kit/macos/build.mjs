// Run from apps/app. One's --update-feed flow requires Developer ID and
// notarization. Link Sparkle into the Swift package for ad hoc builds instead.
import { execFileSync, spawn } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, hkdfSync } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const SPARKLE_VERSION = "2.10.1";
const SPARKLE_SHA256 = "4c2e48a3e50ebcc2c88a58a4c7264a1a99c3c31857ce754357afb9cdb323022a";

const { id, macosId = id, name, version: manifestVersion, updates } = JSON.parse(readFileSync("../../disposabl.json", "utf8"));
const macId = macosId || id;
process.env.DISPOSABL_MACOS_BUILD = "1";
const { OTA_SIGNING_KEY_PEM: pem, CONVEX_SITE_URL: site } = process.env;
delete process.env.OTA_SIGNING_KEY_PEM;
const build = `${process.env.GITHUB_RUN_NUMBER ?? 1}.${process.env.GITHUB_RUN_ATTEMPT ?? 1}`;
if (!/^[1-9]\d*\.[1-9]\d*$/.test(build)) throw new Error("Invalid macOS build number");
const output = resolve(".one/native/macos");
const dist = resolve(output, "updates");
const tools = resolve(".one/sparkle");
const framework = resolve(tools, "Sparkle.xcframework/macos-arm64_x86_64");
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });

function runAsync(cmd, args, opts = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: opts.input !== undefined ? ["pipe", "inherit", "inherit"] : "inherit" });
    if (opts.input !== undefined) {
      child.stdin.write(opts.input);
      child.stdin.end();
    }
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${cmd} ${args[0] ?? ""} exited with code ${code}`));
    });
  });
}

function signingKey() {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 OTA private key");
  // Use the canonical key bytes so PEM line endings cannot change the derived key.
  const master = key.export({ format: "der", type: "pkcs8" });
  const seed = Buffer.from(hkdfSync("sha256", master, macId, "disposabl-sparkle-eddsa-v1", 32));
  master.fill(0);
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  der.fill(0);
  const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
  return { seed, publicKey: publicKey.toString("base64") };
}

function prepareSparkle() {
  const versionStamp = resolve(tools, ".version");
  const cachedReady =
    existsSync(versionStamp) &&
    readFileSync(versionStamp, "utf8").trim() === SPARKLE_VERSION &&
    existsSync(resolve(framework, "Sparkle.framework")) &&
    existsSync(resolve(tools, "bin/generate_appcast")) &&
    existsSync(resolve(tools, "bin/sign_update"));

  if (!cachedReady) {
    const url = `https://github.com/sparkle-project/Sparkle/releases/download/${SPARKLE_VERSION}/Sparkle-for-Swift-Package-Manager.zip`;
    const zip = resolve(tools, "Sparkle.zip");
    rmSync(tools, { recursive: true, force: true });
    mkdirSync(tools, { recursive: true });
    run("curl", ["-fsSL", "--retry", "3", "-o", zip, url]);
    const digest = createHash("sha256").update(readFileSync(zip)).digest("hex");
    if (digest !== SPARKLE_SHA256) {
      throw new Error(`Sparkle ${SPARKLE_VERSION} SHA-256 mismatch`);
    }
    run("unzip", ["-q", zip, "-d", tools]);
    rmSync(zip, { force: true });
    writeFileSync(versionStamp, `${SPARKLE_VERSION}\n`);
  }

  // One 3.5+ reads these flags when it compiles and links the AppMenu dylib.
  process.env.PEACH_HOST_PACKAGES = resolve(tools, "link.json");
  writeFileSync(process.env.PEACH_HOST_PACKAGES, JSON.stringify({
    swiftFlags: [`-F${framework}`],
    linkFlags: [`-F${framework}`, "-framework", "Sparkle"],
    inputs: [], resources: [],
  }));
}

function currentGitCommit() {
  if (process.env.GITHUB_SHA && /^[0-9a-f]{40}$/i.test(process.env.GITHUB_SHA)) {
    return process.env.GITHUB_SHA;
  }
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const key = updates && site && pem ? signingKey() : null;
const base = key && new URL("/updates/macos/", site);
if (base && (base.protocol !== "https:" || base.username || base.password)) {
  throw new Error("Sparkle requires an HTTPS Convex site");
}
rmSync(dist, { recursive: true, force: true });
if (key) prepareSparkle();
run("one", ["build", "--target", "macos"]);
const app = resolve(output, readFileSync(resolve(output, "last-app"), "utf8").split("\n")[0]);
const plist = resolve(app, "Contents/Info.plist");
let speech = null;
try {
  const raw = execFileSync(
    "bun",
    ["-e", "import c from './one.config.ts'; console.log(JSON.stringify(c.native?.app?.speech ?? null))"],
    { encoding: "utf8" },
  ).trim();
  speech = raw ? JSON.parse(raw) : null;
} catch {
  // Ignore when bun or one.config.ts is unavailable; One handles native defaults.
}
const shortVersion =
  typeof manifestVersion === "string" && /^\d+\.\d+\.\d+$/.test(manifestVersion)
    ? manifestVersion
    : `1.${build}`;
const info = {
  CFBundleShortVersionString: shortVersion,
  CFBundleVersion: build,
  ...(key && {
    SUPublicEDKey: key.publicKey,
    SUFeedURL: new URL("appcast.xml", base).href,
    SUEnableAutomaticChecks: true,
    SURequireSignedFeed: true,
    SUVerifyUpdateBeforeExtraction: true,
  }),
};
for (const [keyName, value] of Object.entries(info)) {
  run("plutil", ["-replace", keyName, typeof value === "boolean" ? "-bool" : "-string", String(value), plist]);
}
for (const [keyName, value] of Object.entries({
  ...(speech?.microphone && { NSMicrophoneUsageDescription: speech.microphone }),
  ...(speech?.recognition && { NSSpeechRecognitionUsageDescription: speech.recognition }),
})) {
  run("plutil", ["-replace", keyName, "-string", String(value), plist]);
}
if (key) {
  const frameworks = resolve(app, "Contents/Frameworks");
  const links = execFileSync("otool", ["-L", resolve(frameworks, "OneSwiftPackage_AppMenu.dylib")]);
  if (!links.includes("@rpath/Sparkle.framework/")) throw new Error("AppMenu did not link Sparkle");
  run("ditto", [resolve(framework, "Sparkle.framework"), resolve(frameworks, "Sparkle.framework")]);
  copyFileSync(resolve(tools, "LICENSE"), resolve(app, "Contents/Resources/Sparkle-LICENSE.txt"));
}
run("codesign", ["--force", "--sign", "-", "--preserve-metadata=entitlements", app]);
run("codesign", ["--verify", "--deep", "--strict", app]);

// Package the DMG (fast zlib-level=1) and Sparkle update archive in parallel.
const volumeName = (name || "App").replace(/[/:\0]+/g, " ").trim() || "App";
const stage = resolve(output, "dmg");
const dmg = resolve(output, "release.dmg");

async function buildDmg() {
  rmSync(stage, { recursive: true, force: true });
  rmSync(dmg, { force: true });
  mkdirSync(stage, { recursive: true });
  await runAsync("ditto", [app, resolve(stage, basename(app))]);
  symlinkSync("/Applications", resolve(stage, "Applications"));
  await runAsync("hdiutil", [
    "create", "-volname", volumeName, "-srcfolder", stage, "-ov", "-format", "UDZO",
    "-imagekey", "zlib-level=1", dmg,
  ]);
  await runAsync("hdiutil", ["verify", dmg]);
  rmSync(stage, { recursive: true, force: true });
}

async function buildSparkleFeed() {
  if (!key) return;
  const archive = resolve(output, "release.zip");
  await runAsync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, archive]);
  if (statSync(archive).size > 100 * 1024 * 1024) {
    throw new Error("The macOS ZIP exceeds the 100 MiB Convex HTTP response limit");
  }
  mkdirSync(dist, { recursive: true });
  copyFileSync(archive, resolve(dist, `update-${build}.zip`));
  writeFileSync(resolve(dist, "index.html"), "<!doctype html><title>macOS updates</title>");
  // Stamp gitCommit so plan-release.ts can skip macOS rebuilds on backend/docs/web-only merges.
  const gitCommit = currentGitCommit();
  writeFileSync(
    resolve(dist, "release-meta.json"),
    JSON.stringify({ gitCommit, build, version: shortVersion, builtAt: new Date().toISOString() }, null, 2) + "\n",
  );
  const seedB64 = key.seed.toString("base64");
  await runAsync(resolve(tools, "bin", "generate_appcast"), [
    "--ed-key-file", "-", "--download-url-prefix", base.href, "--maximum-deltas", "0", dist,
  ], { input: seedB64 });
  await runAsync(resolve(tools, "bin", "sign_update"), [
    "--ed-key-file", "-", "--verify", resolve(dist, "appcast.xml"),
  ], { input: seedB64 });
  key.seed.fill(0);
}

await Promise.all([buildDmg(), buildSparkleFeed()]);
