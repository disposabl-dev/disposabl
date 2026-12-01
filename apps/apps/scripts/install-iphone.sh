#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

DEVICE_UDID="${DISPOSABL_IPHONE_UDID:-00008140-001C39D81A13001C}"
CONVEX_ORIGIN="${CONVEX_ORIGIN:-wss://clean-labrador-558.convex.cloud}"
CONVEX_SITE_ORIGIN="${CONVEX_SITE_ORIGIN:-https://www.disposabl.dev}"
BUILD_NUMBER="${DISPOSABL_BUILD_NUMBER:-$(date +%s)}"
TEAM_ID="${DEVELOPMENT_TEAM:-}"

if [[ ! -d modules/apple/PairingEngine.xcframework ]]; then
  /bin/bash scripts/make-pairing-engine.sh
fi

mkdir -p target
working=$(mktemp -d)
trap 'rm -rf "$working"' EXIT

echo "Building Disposabl iOS device archive (CONVEX_SITE_ORIGIN=$CONVEX_SITE_ORIGIN)..."
CONVEX_ORIGIN="$CONVEX_ORIGIN" \
CONVEX_SITE_ORIGIN="$CONVEX_SITE_ORIGIN" \
EXACT_FEEDBACK=0 \
  bun exact.mjs ios --device --extensions none --archive "$working/Exact.ipa" --unsigned --development

echo "Injecting NSBonjourServices (_remotepairing-pairable-host._tcp) into Info.plist..."
python3 - "$working/Exact.ipa" "$working/Disposabl-unsigned.ipa" "$BUILD_NUMBER" <<'PY'
import plistlib, re, sys, zipfile

src, dst, build_num = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(src) as original, zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED) as output:
    entries = original.infolist()
    root, = (entry.filename for entry in entries if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", entry.filename))
    for entry in entries:
        data = original.read(entry)
        if entry.filename == root:
            info = plistlib.loads(data)
            info["CFBundleVersion"] = build_num
            services = list(info.get("NSBonjourServices") or [])
            if "_remotepairing-pairable-host._tcp" not in services:
                services.append("_remotepairing-pairable-host._tcp")
            info["NSBonjourServices"] = services
            if not info.get("NSLocalNetworkUsageDescription"):
                info["NSLocalNetworkUsageDescription"] = (
                    "Disposabl uses your local network to pair with this iPhone so you can sign and install your apps directly."
                )
            data = plistlib.dumps(info, fmt=plistlib.FMT_BINARY)
        output.writestr(entry, data)
PY

cp "$working/Disposabl-unsigned.ipa" target/Disposabl-unsigned.ipa
echo "Built unsigned IPA: $PWD/target/Disposabl-unsigned.ipa"

if [[ "${DISPOSABL_UNSIGNED_ONLY:-0}" == "1" ]]; then
  exit 0
fi

# Find a matching development provisioning profile for dev.disposabl.mobile on this Mac.
PROFILE=$(python3 - "$DEVICE_UDID" "$TEAM_ID" <<'PY'
import glob, os, plistlib, subprocess, sys

udid, team = sys.argv[1], sys.argv[2]
dirs = [
    os.path.expanduser("~/Library/Developer/Xcode/UserData/Provisioning Profiles"),
    os.path.expanduser("~/Library/MobileDevice/Provisioning Profiles"),
]
for d in dirs:
    for path in sorted(glob.glob(os.path.join(d, "*.mobileprovision")) + glob.glob(os.path.join(d, "*.provisionprofile")), key=os.path.getmtime, reverse=True):
        res = subprocess.run(["security", "cms", "-D", "-i", path], capture_output=True)
        if res.returncode != 0:
            continue
        p = plistlib.loads(res.stdout)
        ent = p.get("Entitlements", {})
        app_id = ent.get("application-identifier", "")
        teams = p.get("TeamIdentifier", [])
        devices = p.get("ProvisionedDevices", [])
        if team and team not in teams:
            continue
        if udid and devices and udid not in devices:
            continue
        if app_id.endswith(".dev.disposabl.mobile") or app_id.endswith(".*"):
            print(path)
            sys.exit(0)
PY
)

if [[ -z "$PROFILE" ]]; then
  echo "No matching development provisioning profile found for dev.disposabl.mobile (device $DEVICE_UDID)." >&2
  exit 2
fi

echo "Signing with profile: $PROFILE"
unzip -q "$working/Disposabl-unsigned.ipa" -d "$working/unpacked"
APP_BUNDLE=$(find "$working/unpacked/Payload" -maxdepth 1 -name "*.app" | head -n 1)
cp "$PROFILE" "$APP_BUNDLE/embedded.mobileprovision"

security cms -D -i "$PROFILE" > "$working/profile.plist"
/usr/libexec/PlistBuddy -x -c "Print :Entitlements" "$working/profile.plist" > "$working/entitlements.plist"
TEAM=$(/usr/libexec/PlistBuddy -c "Print :TeamIdentifier:0" "$working/profile.plist")

IDENTITY="${EXACT_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  IDENTITY=$(security find-identity -v -p codesigning | awk -v t="($TEAM)" 'index($0, "Apple Development") && index($0, t) {print $2; exit}')
fi
if [[ -z "$IDENTITY" ]]; then
  IDENTITY=$(security find-identity -v -p codesigning | awk '/Apple Development/ {print $2; exit}')
fi
[[ -n "$IDENTITY" ]] || { echo "No Apple Development signing identity found in Keychain." >&2; exit 3; }

echo "Signing nested frameworks/dylibs and app bundle with identity $IDENTITY..."
if [[ -d "$APP_BUNDLE/Frameworks" ]]; then
  find "$APP_BUNDLE/Frameworks" -maxdepth 2 \( -name "*.dylib" -o -name "*.framework" \) -print0 | while IFS= read -r -d '' item; do
    codesign --force --sign "$IDENTITY" --timestamp=none "$item"
  done
fi
codesign --force --sign "$IDENTITY" --entitlements "$working/entitlements.plist" --timestamp=none "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"

echo "Installing Disposabl onto iPhone $DEVICE_UDID over Wi-Fi..."
xcrun devicectl device install app --device "$DEVICE_UDID" "$APP_BUNDLE"
echo "Disposabl installed on $DEVICE_UDID!"
