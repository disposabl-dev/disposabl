#!/usr/bin/env bun
/**
 * Re-signs a compiled iOS IPA (including embedded PlugIns/*.appex extensions)
 * with the Apple Distribution identity + App Store provisioning profiles and
 * uploads it directly to TestFlight (never App Store production release).
 *
 * Required secrets for live TestFlight upload:
 *   - APP_STORE_CONNECT_ISSUER_ID
 *   - APP_STORE_CONNECT_KEY_ID
 *   - APP_STORE_CONNECT_PRIVATE_KEY  (App Store Connect API .p8 PEM contents)
 *   - IOS_DISTRIBUTION_P12_BASE64    (Base64 Apple Distribution .p12)
 *   - IOS_DISTRIBUTION_P12_PASSWORD
 *   - IOS_APP_STORE_PROFILE_BASE64   (Optional: Base64 App Store .mobileprovision;
 *                                     if omitted, automatically fetched from App Store Connect)
 *   - IOS_EXTENSION_PROFILES_JSON    (Optional: JSON object mapping "<extBundleId>" to
 *                                     "<base64-mobileprovision>" for PlugIns/*.appex;
 *                                     any omitted extension is resolved from App Store Connect)
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APPLE_ORIGIN as appleOrigin,
  bumpSemver,
  createAscToken,
  maxSemver,
  parseAppleRejectedVersion,
  resolveStoreVersion,
} from "@disposabl/kit/scripts/store-version";

export const DT_METADATA_KEYS = [
  "DTPlatformName",
  "DTPlatformVersion",
  "DTPlatformBuild",
  "DTSDKName",
  "DTSDKBuild",
  "DTXcode",
  "DTXcodeBuild",
  "DTCompiler",
  "BuildMachineOSBuild",
];

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const PY_READ_PLIST = `
import base64, datetime, json, plistlib, sys
from pathlib import Path

raw = sys.stdin.buffer.read() if len(sys.argv) < 2 else Path(sys.argv[1]).read_bytes()
if not raw.strip():
    print("null")
    sys.exit(0)

if not raw.startswith(b"bplist"):
    for marker in (b"<?xml", b"<plist"):
        idx = raw.find(marker)
        if idx > 0:
            raw = raw[idx:]
            break

def encode(obj):
    if isinstance(obj, datetime.datetime):
        dt = obj.replace(tzinfo=datetime.timezone.utc) if obj.tzinfo is None else obj.astimezone(datetime.timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")
    if isinstance(obj, bytes):
        return {"__plistDataBase64": base64.b64encode(obj).decode("ascii")}
    if isinstance(obj, dict):
        return {str(k): encode(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [encode(v) for v in obj]
    return obj

data = plistlib.loads(raw)
print(json.dumps(encode(data)))
`;

const PY_WRITE_XML_PLIST = `
import base64, json, plistlib, sys

def decode(obj):
    if isinstance(obj, dict):
        if set(obj.keys()) == {"__plistDataBase64"} and isinstance(obj["__plistDataBase64"], str):
            return base64.b64decode(obj["__plistDataBase64"])
        return {str(k): decode(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [decode(v) for v in obj]
    return obj

data = decode(json.loads(sys.stdin.read()))
sys.stdout.buffer.write(plistlib.dumps(data, fmt=plistlib.FMT_XML))
`;

const PY_STAMP_INFO_PLIST = `
import json, plistlib, sys
from pathlib import Path

info_p = Path(sys.argv[1])
expected_bundle = sys.argv[2]
version = sys.argv[3]
build = sys.argv[4]
set_non_exempt = sys.argv[5] == "1"
dt_meta = json.loads(sys.argv[6])

info = plistlib.loads(info_p.read_bytes())
actual_bundle = info.get("CFBundleIdentifier")
if actual_bundle != expected_bundle:
    raise SystemExit(f"Bundle ID {actual_bundle} != expected {expected_bundle} ({info_p})")
info["CFBundleShortVersionString"] = version
info["CFBundleVersion"] = build
if set_non_exempt:
    info["ITSAppUsesNonExemptEncryption"] = False
for k, v in dt_meta.items():
    if isinstance(v, str) and v:
        info[k] = v
info_p.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
`;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueValues(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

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

function runPython(script, args = [], input = undefined) {
  const res = spawnSync("python3", ["-c", script, ...args], {
    encoding: "utf8",
    input,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`python3 failed (${res.status}): ${(res.stderr || res.stdout || "").trim()}`);
  }
  return res.stdout;
}

export function readPlistFile(plistPath) {
  if (!existsSync(plistPath)) {
    throw new Error(`Missing plist file at ${plistPath}`);
  }
  const out = runPython(PY_READ_PLIST, [plistPath]);
  return JSON.parse(out);
}

export function parsePlistXml(xmlText) {
  if (typeof xmlText !== "string" || !xmlText.trim()) {
    return {};
  }
  const out = runPython(PY_READ_PLIST, [], xmlText);
  const parsed = JSON.parse(out);
  return isPlainObject(parsed) ? parsed : {};
}

export function serializeXmlPlist(data) {
  return runPython(PY_WRITE_XML_PLIST, [], JSON.stringify(data));
}

export function writeEntitlementsPlist(filePath, entitlements) {
  const xml = serializeXmlPlist(entitlements);
  writeFileSync(filePath, xml, { mode: 0o600 });
  return xml;
}

export function readBundleIdentifier(bundleDir) {
  const infoPath = join(bundleDir, "Info.plist");
  if (!existsSync(infoPath)) {
    throw new Error(`Missing Info.plist in bundle ${bundleDir}`);
  }
  const info = readPlistFile(infoPath);
  return typeof info?.CFBundleIdentifier === "string" ? info.CFBundleIdentifier : null;
}

export function discoverAppExtensions(appDir) {
  const plugInsDir = join(appDir, "PlugIns");
  if (!existsSync(plugInsDir)) return [];
  let plugInsStat;
  try {
    plugInsStat = statSync(plugInsDir);
  } catch {
    return [];
  }
  if (!plugInsStat.isDirectory()) return [];

  return readdirSync(plugInsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith(".appex"))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => join(plugInsDir, name));
}

export function findEmbeddedFrameworks(bundleDir) {
  const frameworksDir = join(bundleDir, "Frameworks");
  if (!existsSync(frameworksDir)) return [];
  let rootStat;
  try {
    rootStat = statSync(frameworksDir);
  } catch {
    return [];
  }
  if (!rootStat.isDirectory()) return [];

  const results = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        if (entry.name.endsWith(".framework")) {
          results.push(fullPath);
        }
      } else if (entry.isFile() && entry.name.endsWith(".dylib")) {
        results.push(fullPath);
      }
    }
  };
  walk(frameworksDir);
  return results;
}

export function validateExtensionBundleId(extBundleId, appBundleId, appexName = "") {
  const label = appexName ? ` (${appexName})` : "";
  if (typeof appBundleId !== "string" || !appBundleId.trim()) {
    throw new Error("Main app bundle ID must be a non-empty string.");
  }
  if (typeof extBundleId !== "string" || !extBundleId.trim() || extBundleId !== extBundleId.trim()) {
    throw new Error(`App extension${label} Info.plist is missing a valid CFBundleIdentifier.`);
  }
  const requiredPrefix = `${appBundleId}.`;
  if (!extBundleId.startsWith(requiredPrefix) || extBundleId.length <= requiredPrefix.length) {
    throw new Error(
      `App extension${label} CFBundleIdentifier "${extBundleId}" must start with "${requiredPrefix}" (required by App Store Connect for embedded PlugIns/*.appex bundles).`,
    );
  }
  const suffix = extBundleId.slice(requiredPrefix.length);
  if (suffix.startsWith(".") || suffix.endsWith(".") || suffix.includes("..") || /\s/.test(extBundleId)) {
    throw new Error(`App extension${label} CFBundleIdentifier "${extBundleId}" is malformed.`);
  }
  return extBundleId;
}

export function parseExtensionProfilesJson(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "string") {
    throw new Error(
      'IOS_EXTENSION_PROFILES_JSON must be a JSON object string mapping "<extBundleId>" to "<base64-mobileprovision>".',
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Invalid IOS_EXTENSION_PROFILES_JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      'IOS_EXTENSION_PROFILES_JSON must be a JSON object mapping "<extBundleId>" to "<base64-mobileprovision>".',
    );
  }

  const profiles = {};
  for (const [bundleId, value] of Object.entries(parsed)) {
    if (!bundleId || bundleId !== bundleId.trim() || RESERVED_KEYS.has(bundleId)) {
      throw new Error(`Invalid extension bundle ID key "${bundleId}" in IOS_EXTENSION_PROFILES_JSON.`);
    }
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(
        `IOS_EXTENSION_PROFILES_JSON entry for "${bundleId}" must be a non-empty base64 string.`,
      );
    }
    const compact = value.replace(/\s+/g, "");
    if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
      throw new Error(`IOS_EXTENSION_PROFILES_JSON entry for "${bundleId}" is not valid base64.`);
    }
    if (Buffer.from(compact, "base64").length === 0) {
      throw new Error(`IOS_EXTENSION_PROFILES_JSON entry for "${bundleId}" decoded to empty bytes.`);
    }
    profiles[bundleId] = value.trim();
  }
  return profiles;
}

export function matchEntitlementPattern(value, pattern) {
  if (typeof value !== "string" || typeof pattern !== "string") {
    return value === pattern;
  }
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) {
    return value.startsWith(pattern.slice(0, -1));
  }
  return value === pattern;
}

export function intersectEntitlementValue(origVal, allowedVal, key = "") {
  if (origVal === undefined || origVal === null || allowedVal === undefined || allowedVal === null) {
    return undefined;
  }
  if (
    key === "aps-environment" &&
    typeof origVal === "string" &&
    allowedVal === "production" &&
    (origVal === "production" || origVal === "development")
  ) {
    return "production";
  }
  if (allowedVal === "*") {
    return structuredClone(origVal);
  }
  if (typeof allowedVal === "boolean") {
    if (typeof origVal !== "boolean") return undefined;
    if (allowedVal === true) return origVal;
    return origVal === false ? false : undefined;
  }
  if (typeof allowedVal === "number") {
    return origVal === allowedVal ? origVal : undefined;
  }
  if (typeof allowedVal === "string") {
    if (typeof origVal === "string") {
      return matchEntitlementPattern(origVal, allowedVal) ? origVal : undefined;
    }
    if (Array.isArray(origVal)) {
      const kept = uniqueValues(
        origVal.filter((item) => typeof item === "string" && matchEntitlementPattern(item, allowedVal)),
      );
      return kept.length > 0 ? kept : undefined;
    }
    return undefined;
  }
  if (Array.isArray(allowedVal)) {
    if (Array.isArray(origVal)) {
      const kept = uniqueValues(
        origVal.filter((item) => allowedVal.some((pattern) => matchEntitlementPattern(item, pattern))),
      );
      return kept.length > 0 ? kept : undefined;
    }
    if (typeof origVal === "string") {
      return allowedVal.some((pattern) => matchEntitlementPattern(origVal, pattern)) ? origVal : undefined;
    }
    return undefined;
  }
  if (isPlainObject(allowedVal) && isPlainObject(origVal)) {
    const out = {};
    for (const [subKey, subOrig] of Object.entries(origVal)) {
      if (!Object.prototype.hasOwnProperty.call(allowedVal, subKey)) continue;
      const intersected = intersectEntitlementValue(subOrig, allowedVal[subKey], subKey);
      if (intersected !== undefined) {
        out[subKey] = intersected;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

function parseExpirationDate(raw) {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }
  if (typeof raw === "string" || typeof raw === "number") {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export function validateProvisioningProfile(
  profile,
  { expectedBundleId, expectedTeamId, isExtension = false, now = new Date() } = {},
) {
  if (!isPlainObject(profile)) {
    throw new Error(`Invalid provisioning profile object for ${expectedBundleId || "bundle"}.`);
  }
  const allowed = profile.Entitlements;
  if (!isPlainObject(allowed)) {
    throw new Error(`Provisioning profile for ${expectedBundleId || "bundle"} is missing Entitlements.`);
  }
  const teamIds = profile.TeamIdentifier;
  const team = Array.isArray(teamIds) && typeof teamIds[0] === "string" ? teamIds[0].trim() : "";
  if (!team) {
    throw new Error(`Provisioning profile for ${expectedBundleId || "bundle"} is missing TeamIdentifier.`);
  }
  if (expectedTeamId && team !== expectedTeamId) {
    throw new Error(
      `Extension provisioning profile team "${team}" does not match main app team "${expectedTeamId}" (for ${expectedBundleId}).`,
    );
  }
  const entTeam = allowed["com.apple.developer.team-identifier"];
  if (typeof entTeam === "string" && entTeam.trim() && entTeam.trim() !== team) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} has inconsistent team identifiers ("${team}" vs "${entTeam}").`,
    );
  }

  const appId = typeof allowed["application-identifier"] === "string" ? allowed["application-identifier"] : "";
  const dotIndex = appId.indexOf(".");
  const bundleSuffix = dotIndex > 0 ? appId.slice(dotIndex + 1) : "";
  if (!expectedBundleId || bundleSuffix !== expectedBundleId) {
    throw new Error(
      `App Store profile is for ${appId || "(missing application-identifier)"}, not ${expectedBundleId}`,
    );
  }

  if (profile.ProvisionedDevices !== undefined && profile.ProvisionedDevices !== null) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} must be an App Store Distribution profile (found ProvisionedDevices).`,
    );
  }
  if (profile.ProvisionsAllDevices) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} must be an App Store Distribution profile (found ProvisionsAllDevices).`,
    );
  }
  if (allowed["get-task-allow"] === true) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} must be an App Store Distribution profile (get-task-allow=true is not allowed).`,
    );
  }
  if (!isExtension && allowed["beta-reports-active"] !== true) {
    throw new Error(
      "Provisioning profile must be an App Store Distribution profile (beta-reports-active=true)",
    );
  }

  const expirationDate = parseExpirationDate(profile.ExpirationDate);
  if (!expirationDate) {
    throw new Error(`Provisioning profile for ${expectedBundleId} is missing a valid ExpirationDate.`);
  }
  const nowDate = now instanceof Date ? now : new Date(now);
  if (expirationDate.getTime() <= nowDate.getTime()) {
    throw new Error(
      `Provisioning profile for ${expectedBundleId} has expired (${expirationDate.toISOString()}).`,
    );
  }

  return { appId, team, allowed, expirationDate };
}

export function buildEntitlements(profile, origEntitlements = {}, options = {}) {
  const { appId, team, allowed } = validateProvisioningProfile(profile, options);
  const orig = isPlainObject(origEntitlements) ? origEntitlements : {};

  const ent = {
    "application-identifier": appId,
    "com.apple.developer.team-identifier": team,
    "get-task-allow": false,
  };

  if (allowed["beta-reports-active"] === true) {
    ent["beta-reports-active"] = true;
  }

  if (Object.prototype.hasOwnProperty.call(allowed, "keychain-access-groups")) {
    const allowedKeychain = allowed["keychain-access-groups"];
    const origKeychain = orig["keychain-access-groups"];
    const intersected =
      origKeychain !== undefined
        ? intersectEntitlementValue(origKeychain, allowedKeychain, "keychain-access-groups")
        : undefined;
    if (Array.isArray(intersected) && intersected.length > 0) {
      ent["keychain-access-groups"] = intersected;
    } else {
      const fallback = intersectEntitlementValue([appId], allowedKeychain, "keychain-access-groups");
      if (Array.isArray(fallback) && fallback.length > 0) {
        ent["keychain-access-groups"] = fallback;
      }
    }
  }

  for (const [key, origVal] of Object.entries(orig)) {
    if (Object.prototype.hasOwnProperty.call(ent, key)) continue;
    if (key === "beta-reports-active" || key === "keychain-access-groups") continue;
    if (!Object.prototype.hasOwnProperty.call(allowed, key)) continue;
    const intersected = intersectEntitlementValue(origVal, allowed[key], key);
    if (intersected !== undefined) {
      ent[key] = intersected;
    }
  }

  return ent;
}

export function collectAppleDtMetadata() {
  const devDir = process.env.DEVELOPER_DIR?.trim() || runCapture("xcode-select", ["-p"]).trim();
  const xcodeContents = resolve(devDir, "..");
  const xcodeInfo = readPlistFile(join(xcodeContents, "Info.plist")) ?? {};
  const xcodeVer = readPlistFile(join(xcodeContents, "version.plist")) ?? {};
  const platInfo = readPlistFile(join(devDir, "Platforms/iPhoneOS.platform/Info.plist")) ?? {};
  const sdkVer = runCapture("xcrun", ["--sdk", "iphoneos", "--show-sdk-version"]).trim();
  const sdkBuild = runCapture("xcrun", ["--sdk", "iphoneos", "--show-sdk-build-version"]).trim();
  const platVer = runCapture("xcrun", ["--sdk", "iphoneos", "--show-sdk-platform-version"]).trim();
  const hostBuild = runCapture("sw_vers", ["-buildVersion"]).trim();

  return {
    DTPlatformName: "iphoneos",
    DTPlatformVersion: platVer,
    DTPlatformBuild: sdkBuild,
    DTSDKName: `iphoneos${sdkVer}`,
    DTSDKBuild: sdkBuild,
    DTXcode: String(xcodeInfo.DTXcode ?? ""),
    DTXcodeBuild: String(xcodeVer.ProductBuildVersion || xcodeInfo.DTXcodeBuild || ""),
    DTCompiler: String(
      platInfo.DefaultProperties?.DTCompiler || "com.apple.compilers.llvm.clang.1_0",
    ),
    BuildMachineOSBuild: hostBuild,
  };
}

export function stampBundleInfoPlist(
  bundleDir,
  { expectedBundleId, version, buildNumber, dtMetadata = {}, setNonExemptEncryption = false },
) {
  const infoPlistPath = join(bundleDir, "Info.plist");
  if (!existsSync(infoPlistPath)) {
    throw new Error(`Missing Info.plist in bundle ${bundleDir}`);
  }
  const filteredDtMeta = {};
  for (const key of DT_METADATA_KEYS) {
    const val = dtMetadata?.[key];
    if (typeof val === "string" && val) {
      filteredDtMeta[key] = val;
    }
  }
  runPython(PY_STAMP_INFO_PLIST, [
    infoPlistPath,
    expectedBundleId,
    String(version),
    String(buildNumber),
    setNonExemptEncryption ? "1" : "0",
    JSON.stringify(filteredDtMeta),
  ]);
}

export function stampAndPrepareBundles({
  appDir,
  bundleId,
  version,
  buildNumber,
  dtMetadata = {},
  mainProfile,
  mainOriginalEntitlements = {},
  mainEntitlementsPath,
  extensions = [],
  now = new Date(),
}) {
  const mainValidation = validateProvisioningProfile(mainProfile, {
    expectedBundleId: bundleId,
    isExtension: false,
    now,
  });
  const mainEntitlements = buildEntitlements(mainProfile, mainOriginalEntitlements, {
    expectedBundleId: bundleId,
    isExtension: false,
    now,
  });

  stampBundleInfoPlist(appDir, {
    expectedBundleId: bundleId,
    version,
    buildNumber,
    dtMetadata,
    setNonExemptEncryption: true,
  });
  if (mainEntitlementsPath) {
    writeEntitlementsPlist(mainEntitlementsPath, mainEntitlements);
  }

  const extensionResults = [];
  for (const ext of extensions) {
    const extBundleId = validateExtensionBundleId(ext.extBundleId, bundleId, basename(ext.appexDir));
    const extEntitlements = buildEntitlements(ext.profile, ext.originalEntitlements ?? {}, {
      expectedBundleId: extBundleId,
      expectedTeamId: mainValidation.team,
      isExtension: true,
      now,
    });
    stampBundleInfoPlist(ext.appexDir, {
      expectedBundleId: extBundleId,
      version,
      buildNumber,
      dtMetadata,
      setNonExemptEncryption: false,
    });
    if (ext.entitlementsPath) {
      writeEntitlementsPlist(ext.entitlementsPath, extEntitlements);
    }
    extensionResults.push({
      appexDir: ext.appexDir,
      extBundleId,
      entitlements: extEntitlements,
      entitlementsPath: ext.entitlementsPath,
    });
  }

  return {
    mainTeamId: mainValidation.team,
    mainEntitlements,
    extensions: extensionResults,
  };
}

function extractBundleEntitlements(bundleDir) {
  const res = spawnSync("codesign", ["--display", "--entitlements", "-", "--xml", bundleDir], {
    encoding: "utf8",
  });
  if (res.error) throw res.error;
  if (res.status !== 0 || !res.stdout?.trim()) {
    return {};
  }
  return parsePlistXml(res.stdout);
}

function decodeMobileProvisionPlist(profileBytes, scratch, prefix) {
  const profilePath = join(scratch, `${prefix}.mobileprovision`);
  const profilePlistPath = join(scratch, `${prefix}.plist`);
  writeFileSync(profilePath, profileBytes, { mode: 0o600 });
  const profileXml = runCapture("security", ["cms", "-D", "-i", profilePath]);
  writeFileSync(profilePlistPath, profileXml, { mode: 0o600 });
  return readPlistFile(profilePlistPath);
}

function signEmbeddedFrameworks(bundleDir, identitySha1, keychain) {
  const items = findEmbeddedFrameworks(bundleDir);
  for (const item of items) {
    run("codesign", ["--force", "--sign", identitySha1, "--keychain", keychain, item]);
  }
}

async function ascFetch(creds, path, body, fetchImpl = fetch) {
  const url = new URL(path, appleOrigin);
  if (url.origin !== appleOrigin) throw new Error("Unexpected App Store Connect URL");
  const res = await fetchImpl(url, {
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

export async function resolveAppStoreProfile(
  creds,
  bundleId,
  certSha1Hex,
  { explicitBase64, fetchImpl = fetch, cache } = {},
) {
  if (cache?.has(bundleId)) {
    return cache.get(bundleId);
  }

  const explicit = typeof explicitBase64 === "string" ? explicitBase64.trim() : "";
  if (explicit) {
    const buf = Buffer.from(explicit, "base64");
    cache?.set(bundleId, buf);
    return buf;
  }

  const bundleRes = await ascFetch(
    creds,
    `/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=50`,
    undefined,
    fetchImpl,
  );
  const bundleRecord = (bundleRes?.data ?? []).find((item) => item?.attributes?.identifier === bundleId);
  if (!bundleRecord) {
    throw new Error(`Bundle ID ${bundleId} not found in App Store Connect.`);
  }

  const [profilesRes, certsRes] = await Promise.all([
    ascFetch(creds, `/v1/bundleIds/${bundleRecord.id}/profiles?limit=50`, undefined, fetchImpl),
    ascFetch(
      creds,
      `/v1/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=50`,
      undefined,
      fetchImpl,
    ),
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
        const pCerts = await ascFetch(
          creds,
          `/v1/profiles/${profile.id}/certificates?limit=20`,
          undefined,
          fetchImpl,
        ).catch(() => null);
        const hasCert = (pCerts?.data ?? []).some((c) => c?.id === matchedCertId);
        if (!hasCert) continue;
      }
      const buf = Buffer.from(attr.profileContent, "base64");
      cache?.set(bundleId, buf);
      return buf;
    }
  }

  // Auto-create an active IOS_APP_STORE profile matching the uploaded distribution cert.
  if (!matchedCertId) {
    throw new Error(
      `No active App Store profile found for ${bundleId}, and the uploaded P12 certificate (${certSha1Hex}) was not found in App Store Connect.`,
    );
  }
  const created = await ascFetch(
    creds,
    "/v1/profiles",
    {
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
    },
    fetchImpl,
  );
  const content = created?.data?.attributes?.profileContent;
  if (typeof content !== "string" || !content) {
    throw new Error("App Store Connect did not return profile content.");
  }
  const buf = Buffer.from(content, "base64");
  cache?.set(bundleId, buf);
  return buf;
}

export async function main() {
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
    summary(
      `- **TestFlight**: Skipped — configure GitHub secrets \`${missing.join("`, `")}\` to auto-deliver merges on \`main\` to TestFlight.`,
    );
    return;
  }

  const explicitExtensionProfiles = parseExtensionProfilesJson(process.env.IOS_EXTENSION_PROFILES_JSON);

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

    const profileCache = new Map();
    const profileBytes = await resolveAppStoreProfile(creds, bundleId, identitySha1, {
      explicitBase64: process.env.IOS_APP_STORE_PROFILE_BASE64,
      cache: profileCache,
    });
    const mainProfile = decodeMobileProvisionPlist(profileBytes, scratch, "profile");
    const mainValidation = validateProvisioningProfile(mainProfile, {
      expectedBundleId: bundleId,
      isExtension: false,
    });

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

    const mainOriginalEntitlements = extractBundleEntitlements(appDir);

    // Discover and prepare any embedded PlugIns/*.appex extensions once before version retries.
    const appexDirs = discoverAppExtensions(appDir);
    const preparedExtensions = [];
    const seenExtBundleIds = new Set();
    for (let i = 0; i < appexDirs.length; i++) {
      const appexDir = appexDirs[i];
      const appexName = basename(appexDir);
      const rawExtBundleId = readBundleIdentifier(appexDir);
      const extBundleId = validateExtensionBundleId(rawExtBundleId, bundleId, appexName);
      if (seenExtBundleIds.has(extBundleId)) {
        throw new Error(`Duplicate embedded app extension bundle ID "${extBundleId}" (${appexName}).`);
      }
      seenExtBundleIds.add(extBundleId);

      const safeName = appexName.replace(/[^A-Za-z0-9._-]/g, "_");
      const extProfileBytes = await resolveAppStoreProfile(creds, extBundleId, identitySha1, {
        explicitBase64: explicitExtensionProfiles[extBundleId],
        cache: profileCache,
      });
      const extProfile = decodeMobileProvisionPlist(extProfileBytes, scratch, `ext-${i}-${safeName}-profile`);
      validateProvisioningProfile(extProfile, {
        expectedBundleId: extBundleId,
        expectedTeamId: mainValidation.team,
        isExtension: true,
      });
      const extOriginalEntitlements = extractBundleEntitlements(appexDir);
      const extEntitlementsPath = join(scratch, `ext-${i}-${safeName}-entitlements.plist`);

      preparedExtensions.push({
        appexDir,
        appexName,
        extBundleId,
        profileBytes: extProfileBytes,
        profile: extProfile,
        originalEntitlements: extOriginalEntitlements,
        entitlementsPath: extEntitlementsPath,
      });
    }

    const dtMetadata = collectAppleDtMetadata();
    console.log("Stamped TestFlight DT* metadata:", dtMetadata);

    // Stamp Info.plist, sign, and upload — retrying once/twice with a patch bump if Apple rejects with 90062/90186.
    const entitlementsPath = join(scratch, "entitlements.plist");
    const stampAndSign = (targetVersion) => {
      stampAndPrepareBundles({
        appDir,
        bundleId,
        version: targetVersion,
        buildNumber,
        dtMetadata,
        mainProfile,
        mainOriginalEntitlements,
        mainEntitlementsPath: entitlementsPath,
        extensions: preparedExtensions,
      });

      writeFileSync(join(appDir, "embedded.mobileprovision"), profileBytes);

      // Re-sign embedded PlugIns/*.appex extensions (and their nested Frameworks) before signing the outer .app bundle.
      for (const ext of preparedExtensions) {
        writeFileSync(join(ext.appexDir, "embedded.mobileprovision"), ext.profileBytes);
        signEmbeddedFrameworks(ext.appexDir, identitySha1, keychain);
        run("codesign", [
          "--force",
          "--sign",
          identitySha1,
          "--keychain",
          keychain,
          "--entitlements",
          ext.entitlementsPath,
          ext.appexDir,
        ]);
        run("codesign", ["--verify", "--deep", "--strict", ext.appexDir]);
      }

      // Re-sign embedded frameworks/dylibs depth-first before signing the main .app bundle.
      signEmbeddedFrameworks(appDir, identitySha1, keychain);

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

    if (preparedExtensions.length > 0) {
      console.log(
        `Signed ${preparedExtensions.length} embedded app extension(s): ${preparedExtensions.map((ext) => ext.extBundleId).join(", ")}`,
      );
    }

    summary(
      `- **TestFlight (iOS)**: Uploaded \`${bundleId}\` v${version} (${buildNumber}) to TestFlight internal testing — ${versionNote} (not submitted for App Store review).`,
    );
  } finally {
    spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
    rmSync(scratch, { recursive: true, force: true });
  }
}

const isMain =
  typeof import.meta.main === "boolean"
    ? import.meta.main
    : Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));

if (isMain) {
  await main();
}
