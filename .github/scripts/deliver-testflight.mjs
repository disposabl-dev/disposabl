#!/usr/bin/env bun
/**
 * Re-signs a compiled iOS IPA with the Apple Distribution identity + App Store
 * provisioning profile and uploads it directly to TestFlight (never App Store
 * production release).
 *
 * Required secrets for live TestFlight upload:
 *   - APP_STORE_CONNECT_ISSUER_ID
 *   - APP_STORE_CONNECT_KEY_ID
 *   - APP_STORE_CONNECT_PRIVATE_KEY  (App Store Connect API .p8 PEM contents)
 *   - IOS_DISTRIBUTION_P12_BASE64    (Base64 Apple Distribution .p12)
 *   - IOS_DISTRIBUTION_P12_PASSWORD
 *   - IOS_APP_STORE_PROFILE_BASE64   (Optional: Base64 App Store .mobileprovision;
 *                                     if omitted, automatically fetched from App Store Connect)
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  APPLE_ORIGIN as appleOrigin,
  bumpSemver,
  createAscToken,
  maxSemver,
  parseAppleRejectedVersion,
  resolveStoreVersion,
} from "../../packages/disposabl-kit/scripts/store-version.ts";

function summary(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args[0] ?? ""} exited with status ${res.status}`);
  }
}

function runCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args[0] ?? ""} failed (${res.status}): ${res.stderr || res.stdout || ""}`);
  }
  return res.stdout;
}

async function ascFetch(creds, path, body) {
  const url = new URL(path, appleOrigin);
  if (url.origin !== appleOrigin) throw new Error("Unexpected App Store Connect URL");
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${createAscToken(creds)}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const code = err?.errors?.[0]?.code ?? "";
    const detail = err?.errors?.[0]?.detail ?? "";
    throw new Error(`App Store Connect ${url.pathname} HTTP ${res.status} ${code} ${detail}`.trim());
  }
  return res.status === 204 ? null : res.json();
}

async function resolveAppStoreProfile(creds, bundleId, certSha1Hex) {
  const explicit = process.env.IOS_APP_STORE_PROFILE_BASE64?.trim();
  if (explicit) return Buffer.from(explicit, "base64");

  const bundleRes = await ascFetch(
    creds,
    `/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=10`,
  );
  const bundleRecord = (bundleRes?.data ?? []).find((item) => item?.attributes?.identifier === bundleId);
  if (!bundleRecord) {
    throw new Error(`Bundle ID ${bundleId} not found in App Store Connect.`);
  }

  const [profilesRes, certsRes] = await Promise.all([
    ascFetch(creds, `/v1/bundleIds/${bundleRecord.id}/profiles?limit=50`),
    ascFetch(creds, `/v1/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=50`),
  ]);
  let matchedCertId = null;
  for (const cert of certsRes?.data ?? []) {
    const content = cert?.attributes?.certificateContent;
    if (typeof content !== "string") continue;
    const sha1 = createHash("sha1").update(Buffer.from(content, "base64")).digest("hex");
    if (sha1.toLowerCase() === certSha1Hex.toLowerCase()) {
      matchedCertId = cert.id;
      break;
    }
  }
  const now = Date.now();
  for (const profile of profilesRes?.data ?? []) {
    const attr = profile?.attributes;
    if (
      attr?.profileType === "IOS_APP_STORE" &&
      attr?.profileState === "ACTIVE" &&
      typeof attr?.profileContent === "string" &&
      Date.parse(attr.expirationDate) > now
    ) {
      if (matchedCertId) {
        const pCerts = await ascFetch(creds, `/v1/profiles/${profile.id}/certificates?limit=20`).catch(() => null);
        const hasCert = (pCerts?.data ?? []).some((c) => c?.id === matchedCertId);
        if (!hasCert) continue;
      }
      return Buffer.from(attr.profileContent, "base64");
    }
  }

  // Auto-create an active IOS_APP_STORE profile matching the uploaded distribution cert.
  if (!matchedCertId) {
    throw new Error(
      `No active App Store profile found for ${bundleId}, and the uploaded P12 certificate (${certSha1Hex}) was not found in App Store Connect.`,
    );
  }
  const created = await ascFetch(creds, "/v1/profiles", {
    data: {
      type: "profiles",
      attributes: {
        name: `Disposabl AppStore ${bundleId} ${Date.now()}`,
        profileType: "IOS_APP_STORE",
      },
      relationships: {
        bundleId: { data: { type: "bundleIds", id: bundleRecord.id } },
        certificates: { data: [{ type: "certificates", id: matchedCertId }] },
      },
    },
  });
  const content = created?.data?.attributes?.profileContent;
  if (typeof content !== "string" || !content) {
    throw new Error("App Store Connect did not return profile content.");
  }
  return Buffer.from(content, "base64");
}

async function main() {
  const ipaArg = process.argv[2];
  if (!ipaArg) throw new Error("Usage: deliver-testflight.mjs <path-to-ipa>");
  const ipaPath = resolve(ipaArg);
  if (!existsSync(ipaPath)) throw new Error(`Missing IPA at ${ipaPath}`);

  const issuerId = process.env.APP_STORE_CONNECT_ISSUER_ID?.trim();
  const keyId = process.env.APP_STORE_CONNECT_KEY_ID?.trim();
  const privateKey = process.env.APP_STORE_CONNECT_PRIVATE_KEY?.trim();
  const p12Base64 = process.env.IOS_DISTRIBUTION_P12_BASE64?.trim();
  const p12Password = process.env.IOS_DISTRIBUTION_P12_PASSWORD;

  const missing = [];
  if (!issuerId) missing.push("APP_STORE_CONNECT_ISSUER_ID");
  if (!keyId) missing.push("APP_STORE_CONNECT_KEY_ID");
  if (!privateKey) missing.push("APP_STORE_CONNECT_PRIVATE_KEY");
  if (!p12Base64) missing.push("IOS_DISTRIBUTION_P12_BASE64");
  if (!p12Password) missing.push("IOS_DISTRIBUTION_P12_PASSWORD");

  if (missing.length > 0) {
    console.log(`::notice::Skipping automatic TestFlight upload (missing GitHub secrets: ${missing.join(", ")}).`);
    summary(`- **TestFlight**: Skipped — configure GitHub secrets \`${missing.join("`, `")}\` to auto-deliver merges on \`main\` to TestFlight.`);
    return;
  }

  const project = JSON.parse(readFileSync(resolve("disposabl.json"), "utf8"));
  const bundleId = project.id;
  const floorVersion = maxSemver(project.version || "1.0.0", process.env.APP_VERSION);
  const buildNumber = process.env.APP_BUILD_NUMBER || String(30000 + Number(process.env.GITHUB_RUN_NUMBER || 1));

  const scratch = mkdtempSync(join(tmpdir(), "disposabl-testflight-"));
  const keychain = join(scratch, "signing.keychain-db");
  const keychainPassword = randomBytes(24).toString("hex");
  const creds = { issuerId, keyId, privateKey };

  const resolved = await resolveStoreVersion({
    platform: "ios",
    floorVersion,
    bundleId,
    requestedBuildNumber: Number(buildNumber),
    cwd: process.cwd(),
    appleCreds: creds,
  });
  let version = resolved.effectiveVersion;
  let versionNote = `[${resolved.source}] ${resolved.reason}`;
  console.log(`Resolved TestFlight version ${version} (${buildNumber}) ${versionNote}`);

  try {
    const p12Path = join(scratch, "distribution.p12");
    writeFileSync(p12Path, Buffer.from(p12Base64, "base64"), { mode: 0o600 });

    run("security", ["create-keychain", "-p", keychainPassword, keychain]);
    run("security", ["unlock-keychain", "-p", keychainPassword, keychain]);
    run("security", ["import", p12Path, "-P", p12Password, "-k", keychain, "-T", "/usr/bin/codesign"]);
    run("security", ["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", keychainPassword, keychain]);

    const identitiesOut = runCapture("security", ["find-identity", "-v", "-p", "codesigning", keychain]);
    const identityMatch = identitiesOut.match(/([A-Fa-f0-9]{40})\s+"Apple Distribution:[^"]+"/);
    if (!identityMatch) {
      throw new Error("Could not find a valid Apple Distribution signing identity inside IOS_DISTRIBUTION_P12_BASE64.");
    }
    const identitySha1 = identityMatch[1];

    const profileBytes = await resolveAppStoreProfile(creds, bundleId, identitySha1);
    const profilePath = join(scratch, "profile.mobileprovision");
    const profilePlistPath = join(scratch, "profile.plist");
    writeFileSync(profilePath, profileBytes, { mode: 0o600 });
    const profileXml = runCapture("security", ["cms", "-D", "-i", profilePath]);
    writeFileSync(profilePlistPath, profileXml, { mode: 0o600 });

    const unpackedDir = join(scratch, "unpacked");
    const payloadDir = join(unpackedDir, "Payload");
    let appDir;
    if (statSync(ipaPath).isDirectory() && ipaPath.endsWith(".app")) {
      run("mkdir", ["-p", payloadDir]);
      appDir = join(payloadDir, basename(ipaPath));
      run("ditto", [ipaPath, appDir]);
    } else {
      run("ditto", ["-x", "-k", ipaPath, unpackedDir]);
      const appName = runCapture("ls", [payloadDir]).trim().split("\n").find((entry) => entry.endsWith(".app"));
      if (!appName) throw new Error("No .app bundle found inside IPA Payload/");
      appDir = join(payloadDir, appName);
    }

    const origEntitlementsPath = join(scratch, "original-entitlements.plist");
    const origEnt = spawnSync("codesign", ["--display", "--entitlements", "-", "--xml", appDir], {
      encoding: "utf8",
    });
    writeFileSync(origEntitlementsPath, origEnt.status === 0 ? origEnt.stdout : "", { mode: 0o600 });

    // Stamp Info.plist, sign, and upload — retrying once/twice with a patch bump if Apple rejects with 90062/90186.
    const entitlementsPath = join(scratch, "entitlements.plist");
    const stampAndSign = (targetVersion) => {
      run("python3", [
        "-c",
        `
import datetime, os, plistlib, subprocess, sys
from pathlib import Path
app, scratch, bundle, version, build = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4], sys.argv[5]
info_p = app / "Info.plist"
info = plistlib.loads(info_p.read_bytes())
if info.get("CFBundleIdentifier") != bundle:
    raise SystemExit(f"IPA bundle ID {info.get('CFBundleIdentifier')} != expected {bundle}")
info["CFBundleShortVersionString"] = version
info["CFBundleVersion"] = build
info["ITSAppUsesNonExemptEncryption"] = False

# Populate Apple Xcode/SDK toolchain metadata required by App Store Connect / TestFlight (errors 90507 & 90534).
dev_dir = Path(os.environ.get("DEVELOPER_DIR") or subprocess.check_output(["xcode-select", "-p"], text=True).strip())
xcode_contents = dev_dir.parent
xcode_info = plistlib.loads((xcode_contents / "Info.plist").read_bytes())
xcode_ver = plistlib.loads((xcode_contents / "version.plist").read_bytes())
plat_info = plistlib.loads((dev_dir / "Platforms/iPhoneOS.platform/Info.plist").read_bytes())
sdk_ver = subprocess.check_output(["xcrun", "--sdk", "iphoneos", "--show-sdk-version"], text=True).strip()
sdk_build = subprocess.check_output(["xcrun", "--sdk", "iphoneos", "--show-sdk-build-version"], text=True).strip()
plat_ver = subprocess.check_output(["xcrun", "--sdk", "iphoneos", "--show-sdk-platform-version"], text=True).strip()
host_build = subprocess.check_output(["sw_vers", "-buildVersion"], text=True).strip()
dt_meta = {
    "DTPlatformName": "iphoneos",
    "DTPlatformVersion": plat_ver,
    "DTPlatformBuild": sdk_build,
    "DTSDKName": f"iphoneos{sdk_ver}",
    "DTSDKBuild": sdk_build,
    "DTXcode": str(xcode_info.get("DTXcode", "")),
    "DTXcodeBuild": str(xcode_ver.get("ProductBuildVersion") or xcode_info.get("DTXcodeBuild", "")),
    "DTCompiler": str(plat_info.get("DefaultProperties", {}).get("DTCompiler", "com.apple.compilers.llvm.clang.1_0")),
    "BuildMachineOSBuild": host_build,
}
print("Stamped TestFlight DT* metadata:", dt_meta)
for k, v in dt_meta.items():
    if v:
        info[k] = v
info_p.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))

profile = plistlib.loads((scratch / "profile.plist").read_bytes())
allowed = profile["Entitlements"]
team = profile["TeamIdentifier"][0]
app_id = allowed.get("application-identifier", "")
if app_id.split(".", 1)[-1] != bundle:
    raise SystemExit(f"App Store profile is for {app_id}, not {bundle}")
if "ProvisionedDevices" in profile or profile.get("ProvisionsAllDevices") or allowed.get("beta-reports-active") is not True:
    raise SystemExit("Provisioning profile must be an App Store Distribution profile (beta-reports-active=true)")
if profile["ExpirationDate"] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):
    raise SystemExit("Provisioning profile has expired")

orig_raw = (scratch / "original-entitlements.plist").read_bytes()
orig = plistlib.loads(orig_raw) if orig_raw.strip() else {}
ent = {
    "application-identifier": app_id,
    "com.apple.developer.team-identifier": team,
    "get-task-allow": False,
    "beta-reports-active": True,
    "keychain-access-groups": orig.get("keychain-access-groups", [app_id]),
}
for k, v in orig.items():
    if k in allowed and k not in ent:
        ent[k] = v
(scratch / "entitlements.plist").write_bytes(plistlib.dumps(ent))
`,
        appDir,
        scratch,
        bundleId,
        targetVersion,
        buildNumber,
      ]);

      writeFileSync(join(appDir, "embedded.mobileprovision"), profileBytes);

      // Re-sign embedded frameworks/dylibs depth-first before signing the main .app bundle.
      const frameworksDir = join(appDir, "Frameworks");
      if (existsSync(frameworksDir)) {
        const items = runCapture("find", [
          frameworksDir,
          "-depth",
          "(",
          "-type",
          "f",
          "-name",
          "*.dylib",
          "-o",
          "-type",
          "d",
          "-name",
          "*.framework",
          ")",
        ])
          .trim()
          .split("\n")
          .filter(Boolean);
        for (const item of items) {
          run("codesign", ["--force", "--sign", identitySha1, "--keychain", keychain, item]);
        }
      }

      run("codesign", [
        "--force",
        "--sign",
        identitySha1,
        "--keychain",
        keychain,
        "--entitlements",
        entitlementsPath,
        appDir,
      ]);
      run("codesign", ["--verify", "--deep", "--strict", appDir]);

      const signedIpa = join(scratch, "Disposabl-TestFlight.ipa");
      rmSync(signedIpa, { force: true });
      run("ditto", ["-c", "-k", "--norsrc", "--keepParent", payloadDir, signedIpa]);
      return signedIpa;
    };

    // Write App Store Connect API key in the path xcrun altool expects.
    const keysDir = join(scratch, "private_keys");
    run("mkdir", ["-p", keysDir]);
    const p8Path = join(keysDir, `AuthKey_${keyId}.p8`);
    const pem = privateKey.includes("\\n") ? privateKey.replaceAll("\\n", "\n") : privateKey;
    writeFileSync(p8Path, pem, { mode: 0o600 });

    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const signedIpa = stampAndSign(version);
      const res = spawnSync(
        "xcrun",
        [
          "altool",
          "--upload-app",
          "--type",
          "ios",
          "--file",
          signedIpa,
          "--apiKey",
          keyId,
          "--apiIssuer",
          issuerId,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, API_PRIVATE_KEYS_DIR: keysDir },
        },
      );
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      if (res.error) throw res.error;
      if (res.status === 0) break;

      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
      const isVersionTooLow = /90062|90186|must be higher than previously approved/i.test(combined);
      if (isVersionTooLow && attempt < maxAttempts) {
        const rejectedFloor = parseAppleRejectedVersion(combined);
        const nextVersion = bumpSemver(maxSemver(version, rejectedFloor), "patch");
        console.log(
          `::notice::Apple rejected ${version} as already approved (${rejectedFloor ?? "unknown"}); retrying TestFlight upload as ${nextVersion}.`,
        );
        versionNote = `[retry-90062] bumped ${version} -> ${nextVersion} after Apple rejected ${rejectedFloor ?? version}`;
        version = nextVersion;
        continue;
      }
      throw new Error(`xcrun --upload-app exited with status ${res.status}`);
    }

    summary(
      `- **TestFlight (iOS)**: Uploaded \`${bundleId}\` v${version} (${buildNumber}) to TestFlight internal testing — ${versionNote} (not submitted for App Store review).`,
    );
  } finally {
    spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
    rmSync(scratch, { recursive: true, force: true });
  }
}

await main();
