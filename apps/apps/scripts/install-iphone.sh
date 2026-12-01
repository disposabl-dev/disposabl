#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

DEVICE_UDID="${DISPOSABL_IPHONE_UDID:-00008140-001C39D81A13001C}"
CONVEX_ORIGIN="${CONVEX_ORIGIN:-wss://clean-labrador-558.convex.cloud}"
CONVEX_SITE_ORIGIN="${CONVEX_SITE_ORIGIN:-https://www.disposabl.dev}"
BUILD_NUMBER="${DISPOSABL_BUILD_NUMBER:-$(date +%s)}"
TEAM_ID="${DEVELOPMENT_TEAM:-XP9JVYA69J}"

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

# Build built-in DisposablVPN.appex (NEPacketTunnelProvider) & refresh matching profiles via Xcode.
echo "Building built-in DisposablVPN.appex (team $TEAM_ID)..."
VPN_DIR="$working/vpn-build"
mkdir -p "$VPN_DIR"
cp scripts/vpn-extension/PacketTunnelProvider.swift "$VPN_DIR/Tunnel.swift"
cat > "$VPN_DIR/App.swift" <<'SWIFT'
import UIKit
@main class AppDelegate: UIResponder, UIApplicationDelegate {}
SWIFT
cat > "$VPN_DIR/App.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Stub</string>
<key>CFBundleIdentifier</key><string>\$(PRODUCT_BUNDLE_IDENTIFIER)</string>
<key>CFBundleName</key><string>Disposabl</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>${BUILD_NUMBER}</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
</dict></plist>
PLIST
cat > "$VPN_DIR/Tunnel.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>DisposablVPN</string>
<key>CFBundleIdentifier</key><string>\$(PRODUCT_BUNDLE_IDENTIFIER)</string>
<key>CFBundleName</key><string>DisposablVPN</string>
<key>CFBundleDisplayName</key><string>Disposabl Local VPN</string>
<key>CFBundlePackageType</key><string>XPC!</string>
<key>CFBundleVersion</key><string>${BUILD_NUMBER}</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>NSExtension</key><dict>
  <key>NSExtensionPointIdentifier</key><string>com.apple.networkextension.packet-tunnel</string>
  <key>NSExtensionPrincipalClass</key><string>\$(PRODUCT_MODULE_NAME).PacketTunnelProvider</string>
</dict>
</dict></plist>
PLIST
cat > "$VPN_DIR/VPN.entitlements" <<'ENT'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.developer.networking.networkextension</key>
<array><string>packet-tunnel-provider</string></array>
</dict></plist>
ENT

mkdir -p "$VPN_DIR/VpnExt.xcodeproj/xcshareddata/xcschemes"
cat > "$VPN_DIR/VpnExt.xcodeproj/project.pbxproj" <<PBX
// !\$*UTF8*\$!
{
  archiveVersion = 1;
  objectVersion = 56;
  objects = {
    10000001 = { isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = App.swift; sourceTree = "<group>"; };
    10000002 = { isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = Stub.app; sourceTree = BUILT_PRODUCTS_DIR; };
    10000003 = { isa = PBXBuildFile; fileRef = 10000001; };
    10000004 = { isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (10000003, ); runOnlyForDeploymentPostprocessing = 0; };
    20000001 = { isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = Tunnel.swift; sourceTree = "<group>"; };
    20000002 = { isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = DisposablVPN.appex; sourceTree = BUILT_PRODUCTS_DIR; };
    20000003 = { isa = PBXBuildFile; fileRef = 20000001; };
    20000004 = { isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (20000003, ); runOnlyForDeploymentPostprocessing = 0; };
    20000005 = { isa = PBXBuildFile; fileRef = 20000002; settings = { ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };
    20000006 = { isa = PBXCopyFilesBuildPhase; buildActionMask = 2147483647; dstPath = ""; dstSubfolderSpec = 13; files = (20000005, ); name = "Embed App Extensions"; runOnlyForDeploymentPostprocessing = 0; };
    10000005 = { isa = PBXGroup; children = (10000001, 20000001, 10000002, 20000002, ); sourceTree = "<group>"; };
    10000006 = {
      isa = XCBuildConfiguration; name = Release;
      buildSettings = {
        CODE_SIGN_STYLE = Automatic; DEVELOPMENT_TEAM = ${TEAM_ID};
        CODE_SIGN_ENTITLEMENTS = VPN.entitlements;
        INFOPLIST_FILE = App.plist; IPHONEOS_DEPLOYMENT_TARGET = 17.0;
        PRODUCT_BUNDLE_IDENTIFIER = dev.disposabl.mobile; PRODUCT_NAME = Stub;
        SDKROOT = iphoneos; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2";
      };
    };
    20000007 = {
      isa = XCBuildConfiguration; name = Release;
      buildSettings = {
        CODE_SIGN_STYLE = Automatic; DEVELOPMENT_TEAM = ${TEAM_ID};
        CODE_SIGN_ENTITLEMENTS = VPN.entitlements;
        INFOPLIST_FILE = Tunnel.plist; IPHONEOS_DEPLOYMENT_TARGET = 17.0;
        PRODUCT_BUNDLE_IDENTIFIER = dev.disposabl.mobile.vpn; PRODUCT_NAME = DisposablVPN;
        SDKROOT = iphoneos; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2";
        APPLICATION_EXTENSION_API_ONLY = YES;
      };
    };
    10000007 = { isa = XCConfigurationList; buildConfigurations = (10000006, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
    20000008 = { isa = XCConfigurationList; buildConfigurations = (20000007, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
    10000008 = { isa = XCConfigurationList; buildConfigurations = (10000006, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
    20000010 = { isa = PBXContainerItemProxy; containerPortal = 10000010; proxyType = 1; remoteGlobalIDString = 20000009; remoteInfo = DisposablVPN; };
    20000011 = { isa = PBXTargetDependency; target = 20000009; targetProxy = 20000010; };
    20000009 = {
      isa = PBXNativeTarget; buildConfigurationList = 20000008;
      buildPhases = (20000004, ); buildRules = (); dependencies = ();
      name = DisposablVPN; productName = DisposablVPN; productReference = 20000002;
      productType = "com.apple.product-type.app-extension";
    };
    10000009 = {
      isa = PBXNativeTarget; buildConfigurationList = 10000007;
      buildPhases = (10000004, 20000006, ); buildRules = (); dependencies = (20000011, );
      name = Stub; productName = Stub; productReference = 10000002;
      productType = "com.apple.product-type.application";
    };
    10000010 = {
      isa = PBXProject;
      attributes = { LastUpgradeCheck = 1600; TargetAttributes = {
        10000009 = { ProvisioningStyle = Automatic; DevelopmentTeam = ${TEAM_ID}; };
        20000009 = { ProvisioningStyle = Automatic; DevelopmentTeam = ${TEAM_ID}; };
      }; };
      buildConfigurationList = 10000008; compatibilityVersion = "Xcode 14.0"; developmentRegion = en;
      hasScannedForEncodings = 0; knownRegions = (en, ); mainGroup = 10000005;
      productRefGroup = 10000005; projectDirPath = ""; projectRoot = "";
      targets = (10000009, 20000009, );
    };
  };
  rootObject = 10000010;
}
PBX
cat > "$VPN_DIR/VpnExt.xcodeproj/xcshareddata/xcschemes/Stub.xcscheme" <<'SCHEME'
<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="1600" version="1.7">
  <BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES">
    <BuildActionEntries>
      <BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">
        <BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="10000009" BuildableName="Stub.app" BlueprintName="Stub" ReferencedContainer="container:VpnExt.xcodeproj"/>
      </BuildActionEntry>
    </BuildActionEntries>
  </BuildAction>
</Scheme>
SCHEME

xcodebuild -project "$VPN_DIR/VpnExt.xcodeproj" -scheme Stub -configuration Release \
  -destination "id=$DEVICE_UDID" -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  SYMROOT="$VPN_DIR/out" -quiet

STUB_APP="$VPN_DIR/out/Release-iphoneos/Stub.app"
APP_PROFILE="$STUB_APP/embedded.mobileprovision"
VPN_APPEX="$STUB_APP/PlugIns/DisposablVPN.appex"
[[ -f "$APP_PROFILE" && -d "$VPN_APPEX" ]] || { echo "Failed to build DisposablVPN.appex or provisioning profile" >&2; exit 2; }

security cms -D -i "$APP_PROFILE" > "$working/profile.plist"
/usr/libexec/PlistBuddy -x -c "Print :Entitlements" "$working/profile.plist" > "$working/entitlements.plist"

IDENTITY="${EXACT_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  IDENTITY=$(python3 - "$working/profile.plist" <<'PY'
import hashlib, plistlib, subprocess, sys
p = plistlib.load(open(sys.argv[1], "rb"))
hashes = {hashlib.sha1(c).hexdigest().upper() for c in p.get("DeveloperCertificates", [])}
out = subprocess.check_output(["security", "find-identity", "-v", "-p", "codesigning"], text=True)
for line in out.splitlines():
    parts = line.strip().split()
    if len(parts) >= 2 and parts[1].upper() in hashes:
        print(parts[1])
        sys.exit(0)
PY
)
fi
[[ -n "$IDENTITY" ]] || { echo "No matching Apple Development signing identity found in Keychain." >&2; exit 3; }

unzip -q "$working/Disposabl-unsigned.ipa" -d "$working/unpacked"
APP_BUNDLE=$(find "$working/unpacked/Payload" -maxdepth 1 -name "*.app" | head -n 1)
cp "$APP_PROFILE" "$APP_BUNDLE/embedded.mobileprovision"
mkdir -p "$APP_BUNDLE/PlugIns"
rm -rf "$APP_BUNDLE/PlugIns/DisposablVPN.appex"
cp -R "$VPN_APPEX" "$APP_BUNDLE/PlugIns/DisposablVPN.appex"

echo "Signing frameworks, built-in DisposablVPN.appex, and Disposabl.app ($IDENTITY)..."
if [[ -d "$APP_BUNDLE/Frameworks" ]]; then
  find "$APP_BUNDLE/Frameworks" -maxdepth 2 \( -name "*.dylib" -o -name "*.framework" \) -print0 | while IFS= read -r -d '' item; do
    codesign --force --sign "$IDENTITY" --timestamp=none "$item"
  done
fi
codesign --force --sign "$IDENTITY" --entitlements "$working/entitlements.plist" --timestamp=none "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"

echo "Installing Disposabl (with built-in Local VPN) onto iPhone $DEVICE_UDID over Wi-Fi..."
xcrun devicectl device install app --device "$DEVICE_UDID" "$APP_BUNDLE"
echo "Disposabl installed on $DEVICE_UDID!"
