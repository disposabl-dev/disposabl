#!/usr/bin/env python3
"""Zero-dependency Mach-O arm64 + platform + Info.plist bundle verifier (no llvm-23 required)."""
import plistlib
import struct
import subprocess
import sys
from pathlib import Path

MH_MAGIC_64 = 0xFEEDFACF
CPU_TYPE_ARM64 = 0x0100000C
LC_BUILD_VERSION = 0x32
PLATFORM_MACOS = 1
PLATFORM_IOS = 2

bundle, platform, expected_id = sys.argv[1], sys.argv[2], sys.argv[3]
root = Path(bundle) / "Contents" if platform == "macos" else Path(bundle)
with (root / "Info.plist").open("rb") as f:
    plist = plistlib.load(f)

exe = plist.get("CFBundleExecutable", "")
bid = plist.get("CFBundleIdentifier", "")
if bid != expected_id:
    raise SystemExit(f"CFBundleIdentifier mismatch: expected {expected_id}, got {bid}")
if not exe or "/" in exe:
    raise SystemExit(f"Invalid CFBundleExecutable: {exe!r}")

binary = (root / "MacOS" / exe) if platform == "macos" else (root / exe)
data = binary.read_bytes()
magic, cputype, _cpusub, _ft, ncmds, sizeofcmds = struct.unpack_from("<IIIIII", data, 0)
if magic != MH_MAGIC_64:
    raise SystemExit(f"Not a thin 64-bit Mach-O: {magic:#x}")
if cputype != CPU_TYPE_ARM64:
    raise SystemExit(f"Not arm64 Mach-O: {cputype:#x}")

want_plat = PLATFORM_MACOS if platform == "macos" else PLATFORM_IOS
found_plat = None
off = 32
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", data, off)
    if cmd == LC_BUILD_VERSION:
        found_plat = struct.unpack_from("<I", data, off + 8)[0]
        break
    off += cmdsize

if found_plat != want_plat:
    raise SystemExit(f"Mach-O platform mismatch: expected {want_plat}, got {found_plat}")

if platform == "macos":
    sig = subprocess.check_output(
        ["rcodesign", "print-signature-info", "--config-file", "/dev/null", str(binary)],
        text=True,
    )
    if "ADHOC" not in sig:
        raise SystemExit("macOS binary missing ADHOC code signature")

print(f"verified {platform} bundle: id={bid} exe={exe} arch=arm64 platform={found_plat}")
