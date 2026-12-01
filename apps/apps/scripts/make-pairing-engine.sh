#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision=4e6aa7d9053cfbbd6ef7b5dfb40bee5f7c4257f9
working=$(mktemp -d)
trap 'rm -rf "$working"' EXIT
curl -fsSL --retry 2 "https://codeload.github.com/GhouI/PhonePair/tar.gz/$revision" |
  tar -xz -C "$working" --strip-components=1
# Reuse the MIT-licensed pairing engine only. The Disposabl UI and key storage are local.
sed -i '' 's/PhonePair on this iPhone/Disposabl/g; s/PhonePair-/Disposabl-/g' "$working/core/src/lib.rs"
# Build both Rust libraries into one archive to avoid duplicate runtime symbols.
python3 - "$working/core" "$PWD/scripts/signing-engine" <<'PATCH_RUST'
import json
import sys
from pathlib import Path

core, signing = map(Path, sys.argv[1:])
manifest = core / "Cargo.toml"
sdk = json.dumps(str(signing))
text = manifest.read_text().replace(
    "[dependencies]",
    f'[dependencies]\ninstall-lab-signing = {{ path = {sdk}, optional = true }}',
    1,
)
manifest.write_text(text)
source = core / "src/lib.rs"
with source.open("a") as output:
    output.write("""
#[cfg(feature = "install-lab-signing")]
mod install_lab_signing_bridge {
    use std::ffi::c_char;

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn il_sign_start(input: *const c_char) -> i32 {
        unsafe { install_lab_signing::il_sign_start(input) }
    }

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn il_sign_reply(input: *const c_char) -> i32 {
        unsafe { install_lab_signing::il_sign_reply(input) }
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn il_sign_status() -> *mut c_char {
        install_lab_signing::il_sign_status()
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn il_sign_cancel() {
        install_lab_signing::il_sign_cancel()
    }

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn il_profile_device_id(path: *const c_char) -> *mut c_char {
        unsafe { install_lab_signing::il_profile_device_id(path) }
    }

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn il_inspect_ipa(path: *const c_char) -> *mut c_char {
        unsafe { install_lab_signing::il_inspect_ipa(path) }
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn il_max_ipa_bytes() -> u64 {
        install_lab_signing::il_max_ipa_bytes()
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn il_has_saved_session() -> i32 {
        install_lab_signing::il_has_saved_session()
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn il_clear_saved_session() {
        install_lab_signing::il_clear_saved_session()
    }

    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn il_sign_free(value: *mut c_char) {
        unsafe { install_lab_signing::il_sign_free(value) }
    }
}
""")
PATCH_RUST
cargo_bin="${CARGO:-$HOME/.cargo/bin/cargo}"
build_dir="$PWD/target/pairing-engine"
IPHONEOS_DEPLOYMENT_TARGET=17.0 "$cargo_bin" build --manifest-path "$working/core/Cargo.toml" \
  --release --features install-lab-signing --target aarch64-apple-ios --target-dir "$build_dir"
IPHONEOS_DEPLOYMENT_TARGET=17.0 "$cargo_bin" build --manifest-path "$working/core/Cargo.toml" \
  --locked --release --target aarch64-apple-ios-sim --target-dir "$build_dir"
xcodebuild -create-xcframework \
  -library "$build_dir/aarch64-apple-ios/release/libphonepair_core.a" \
  -library "$build_dir/aarch64-apple-ios-sim/release/libphonepair_core.a" \
  -output "$working/PairingEngine.xcframework"
rm -rf modules/apple/PairingEngine.xcframework
mv "$working/PairingEngine.xcframework" modules/apple/
