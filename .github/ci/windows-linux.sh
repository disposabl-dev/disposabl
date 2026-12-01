#!/usr/bin/env bash
# Ubuntu x86_64 cross-compilation toolchain for Exact Windows x64 (`x86_64-pc-windows-msvc`).
# Mirrors apple-linux.sh: installs clang-cl / lld-link / llvm-lib / xwin (Microsoft CRT & Win11 SDK
# headers + import libs), extracts Microsoft VC++ Redistributable DLLs (for VCToolsRedistDir), and
# extracts Microsoft's fxc.exe + d3dcompiler_47.dll (wrapped via wine64 for Ink DX11 DXBC shaders).
#
# Usage (sourced by native.sh / cache-build.sh):
#   source .github/ci/windows-linux.sh
#   windows_linux prepare "$ci_dir"
#   windows_linux env

XWIN_VERSION=0.10.0
XWIN_URL="https://github.com/Jake-Shadle/xwin/releases/download/${XWIN_VERSION}/xwin-${XWIN_VERSION}-x86_64-unknown-linux-musl.tar.gz"
XWIN_SHA_URL="${XWIN_URL}.sha256"

windows_linux_root() {
  echo "${EXACT_WINDOWS_ROOT:-$HOME/.cache/exact-windows}"
}

windows_linux_env() {
  local win_root xwin_dir redist_dir cflags
  win_root=$(windows_linux_root)
  xwin_dir="$win_root/xwin"
  redist_dir=$(find "$win_root/redist" -maxdepth 5 -type d -path '*/VC/Redist/MSVC/*' 2>/dev/null | sort -V | tail -n 1 || true)

  export EXACT_WINDOWS_ROOT="$win_root"
  export EXACT_WINDOWS_WINEPREFIX="${EXACT_WINDOWS_WINEPREFIX:-$win_root/wineprefix}"
  export PATH="$win_root/bin:$PATH"
  [[ -n "$redist_dir" ]] && export VCToolsRedistDir="$redist_dir"

  export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=lld-link
  export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS="-Lnative=${xwin_dir}/crt/lib/x86_64 -Lnative=${xwin_dir}/sdk/lib/um/x86_64 -Lnative=${xwin_dir}/sdk/lib/ucrt/x86_64"
  export CC_x86_64_pc_windows_msvc=clang-cl
  export CXX_x86_64_pc_windows_msvc=clang-cl
  export AR_x86_64_pc_windows_msvc=llvm-lib
  cflags="--target=x86_64-pc-windows-msvc -Wno-unused-command-line-argument -D_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH /imsvc ${xwin_dir}/crt/include /imsvc ${xwin_dir}/sdk/include/ucrt /imsvc ${xwin_dir}/sdk/include/um /imsvc ${xwin_dir}/sdk/include/shared"
  export CFLAGS_x86_64_pc_windows_msvc="$cflags"
  export CXXFLAGS_x86_64_pc_windows_msvc="$cflags"
}

windows_linux_install_deps() {
  local need=() need_wine=0
  command -v clang-cl >/dev/null 2>&1 || need+=(clang)
  command -v lld-link >/dev/null 2>&1 || need+=(lld)
  command -v llvm-lib >/dev/null 2>&1 || need+=(llvm)
  command -v msiextract >/dev/null 2>&1 || need+=(msitools)
  command -v wine64 >/dev/null 2>&1 || command -v wine >/dev/null 2>&1 || need_wine=1
  command -v unzip >/dev/null 2>&1 || need+=(unzip)
  command -v zip >/dev/null 2>&1 || need+=(zip)
  if (( ${#need[@]} > 0 || need_wine )); then
    sudo apt-get -qq update
    if (( ${#need[@]} > 0 )); then
      sudo NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends "${need[@]}" >/dev/null
    fi
    if (( need_wine )); then
      sudo NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends wine64 wine >/dev/null
    fi
  fi
}

windows_linux_write_fxc_shim() {
  local win_root=$1
  mkdir -p "$win_root/bin"
  # Ubuntu's clang/lld/llvm packages do not always expose unversioned clang-cl / lld-link / llvm-lib symlinks.
  if ! command -v clang-cl >/dev/null 2>&1; then
    local cc_bin; cc_bin=$(command -v clang-cl-18 || command -v clang-18 || command -v clang)
    ln -sfn "$cc_bin" "$win_root/bin/clang-cl"
  fi
  if ! command -v lld-link >/dev/null 2>&1; then
    local ld_bin; ld_bin=$(command -v lld-link-18 || command -v lld-18 || command -v lld)
    ln -sfn "$ld_bin" "$win_root/bin/lld-link"
  fi
  if ! command -v llvm-lib >/dev/null 2>&1; then
    local ar_bin; ar_bin=$(command -v llvm-lib-18 || command -v llvm-ar-18 || command -v llvm-ar)
    ln -sfn "$ar_bin" "$win_root/bin/llvm-lib"
  fi
  cat > "$win_root/bin/fxc.exe" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
win_root="${EXACT_WINDOWS_ROOT:?}"
export WINEDEBUG="${WINEDEBUG:--all}"
export WINEARCH=win64
export WINEDLLOVERRIDES="d3dcompiler_47=n,b"
export WINEPREFIX="${EXACT_WINDOWS_WINEPREFIX:-$win_root/wineprefix}"
mkdir -p "$WINEPREFIX"
wine_bin=$(command -v wine64 || command -v wine || { [[ -x /usr/lib/wine/wine64 ]] && echo /usr/lib/wine/wine64; })
to_win() {
  local abs
  abs=$(realpath -m "$1")
  printf 'Z:%s' "${abs//\//\\}"
}
args=()
convert_next=0
for arg in "$@"; do
  if (( convert_next )); then
    args+=("$(to_win "$arg")")
    convert_next=0
  elif [[ "$arg" == /Fo || "$arg" == /Fh || "$arg" == /Fc || "$arg" == /Fd || "$arg" == /Fe ]]; then
    args+=("$arg")
    convert_next=1
  elif [[ "$arg" == /*/* ]] || [[ "$arg" != /* && -e "$arg" ]]; then
    args+=("$(to_win "$arg")")
  else
    args+=("$arg")
  fi
done
exec "$wine_bin" "$win_root/fxc/fxc.exe" "${args[@]}"
SHIM
  chmod +x "$win_root/bin/fxc.exe"
  ln -sfn "$win_root/bin/fxc.exe" "$win_root/bin/fxc"
}

windows_linux() {
  local action=${1:?Expected prepare or env}
  local win_root work
  win_root=$(windows_linux_root)

  if [[ "$action" == env ]]; then
    windows_linux_env
    return 0
  fi

  windows_linux_install_deps
  mkdir -p "$win_root/bin" "$win_root/fxc" "$win_root/redist"

  # 1. Microsoft MSVC CRT + Windows SDK headers & import libraries via xwin
  if [[ ! -f "$win_root/xwin/.ready-v${XWIN_VERSION}" ]]; then
    work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-xwin.XXXXXX")
    (
      set -euo pipefail
      trap 'rm -rf "$work"' EXIT
      curl -fsSL --retry 3 "$XWIN_URL" -o "$work/xwin.tar.gz"
      expected=$(curl -fsSL --retry 3 "$XWIN_SHA_URL" | awk '{print $1}')
      printf '%s  %s\n' "$expected" "$work/xwin.tar.gz" | sha256sum -c -
      tar -xzf "$work/xwin.tar.gz" --strip-components=1 -C "$work"
      rm -rf "$win_root/xwin"
      "$work/xwin" --accept-license --arch x86_64 --cache-dir "$work/cache" splat --output "$win_root/xwin"
      touch "$win_root/xwin/.ready-v${XWIN_VERSION}"
    )
  fi

  # 2. VC++ Redistributable DLLs (VCToolsRedistDir) + Windows SDK fxc.exe & d3dcompiler_47.dll
  if [[ ! -f "$win_root/fxc/fxc.exe" || ! -f "$win_root/fxc/d3dcompiler_47.dll" || -z "$(find "$win_root/redist" -name vcruntime140.dll -print -quit 2>/dev/null)" ]]; then
    work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-win-sdk.XXXXXX")
    (
      set -euo pipefail
      trap 'rm -rf "$work"' EXIT
      python3 - "$work" "$win_root" <<'PY'
import json, os, re, shutil, subprocess, sys, urllib.request, zipfile
from pathlib import Path

work = Path(sys.argv[1])
win_root = Path(sys.argv[2])

def fetch(url, dest=None):
    req = urllib.request.Request(url, headers={"User-Agent": "disposabl-exact-ci/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    if dest is not None:
        dest.write_bytes(data)
    return data

ch = json.loads(fetch("https://aka.ms/vs/17/release/channel"))
man_url = next(i["payloads"][0]["url"] for i in ch["channelItems"] if i.get("id") == "Microsoft.VisualStudio.Manifests.VisualStudio")
man = json.loads(fetch(man_url))

# A. Latest Microsoft.VC.*.CRT.Redist.X64.base VSIX -> VC++ Redistributable DLLs
redist_pkgs = [
    p for p in man["packages"]
    if re.match(r"^Microsoft\.VC\.\d+\.\d+\.\d+\.\d+\.CRT\.Redist\.X64\.base$", p.get("id", ""))
    and p.get("payloads")
]
redist_pkgs.sort(key=lambda p: [int(x) for x in re.findall(r"\d+", p.get("version", "0"))])
redist_url = redist_pkgs[-1]["payloads"][0]["url"]
vsix = work / "crt-redist.vsix"
fetch(redist_url, vsix)
redist_out = win_root / "redist"
if redist_out.exists():
    shutil.rmtree(redist_out)
redist_out.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(vsix) as z:
    for name in z.namelist():
        if "/x64/Microsoft.VC" in name and name.lower().endswith(".dll") and "/debug_nonredist/" not in name:
            target = redist_out / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(name))

# B. Windows SDK Store Apps Tools MSI + referenced .cabs -> fxc.exe + d3dcompiler_47.dll
sdk_pkgs = [p for p in man["packages"] if p.get("id", "").startswith("Win11SDK_10.0.") and p.get("payloads")]
sdk_pkgs.sort(key=lambda p: [int(x) for x in re.findall(r"\d+", p.get("id", "0"))])
sdk_pkg = sdk_pkgs[-1]
payload_by_name = {Path(pl["fileName"].replace("\\", "/")).name: pl["url"] for pl in sdk_pkg["payloads"]}
msi_name = "Windows SDK for Windows Store Apps Tools-x86_en-us.msi"
msi_dir = work / "msi"
msi_dir.mkdir(parents=True, exist_ok=True)
msi_path = msi_dir / msi_name
msi_bytes = fetch(payload_by_name[msi_name], msi_path)
for cab in sorted(set(c.decode() for c in re.findall(rb"[a-f0-9]{32}\.cab", msi_bytes))):
    if cab in payload_by_name:
        fetch(payload_by_name[cab], msi_dir / cab)

extract_dir = work / "extracted"
extract_dir.mkdir(parents=True, exist_ok=True)
subprocess.run(["msiextract", "-C", str(extract_dir), str(msi_path)], check=True, stdout=subprocess.DEVNULL)

fxc_out = win_root / "fxc"
fxc_out.mkdir(parents=True, exist_ok=True)
def is_pe64(path):
    data = path.read_bytes()
    if len(data) < 0x40 or data[:2] != b"MZ":
        return False
    pe = int.from_bytes(data[0x3c:0x40], "little")
    return pe + 6 <= len(data) and data[pe:pe+4] == b"PE\0\0" and int.from_bytes(data[pe+4:pe+6], "little") == 0x8664

for want in ("fxc.exe", "d3dcompiler_47.dll"):
    matches = [p for p in extract_dir.rglob("*") if p.is_file() and p.name.lower() == want]
    pe64 = [p for p in matches if is_pe64(p)]
    x64 = [p for p in matches if "x64" in [part.lower() for part in p.parts]]
    chosen = (pe64 or x64 or matches)[0]
    shutil.copy2(chosen, fxc_out / want)
# Copy x64 CRT DLLs beside fxc.exe so Wine loads them without needing system32 setup
for dll in (win_root / "redist").rglob("*.dll"):
    shutil.copy2(dll, fxc_out / dll.name)
PY
    )
  fi

  windows_linux_write_fxc_shim "$win_root"
  windows_linux_env
  # Quick 1-second self-test that wine64 + fxc.exe compiles DX11 DXBC shaders cleanly
  local fxc_test
  fxc_test=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-fxc-test.XXXXXX")
  printf 'float4 main() : SV_Position { return float4(0,0,0,1); }\n' > "$fxc_test/t.hlsl"
  if ! "$win_root/bin/fxc.exe" /nologo /T vs_5_0 /E main /Fo "$fxc_test/t.dxbc" "$fxc_test/t.hlsl"; then
    echo "fxc.exe self-test failed; re-running with WINEDEBUG=err+all:" >&2
    WINEDEBUG=err+all "$win_root/bin/fxc.exe" /nologo /T vs_5_0 /E main /Fo "$fxc_test/t.dxbc" "$fxc_test/t.hlsl" >&2 || true
    file "$win_root/fxc/fxc.exe" "$win_root/fxc/d3dcompiler_47.dll" >&2 || true
    rm -rf "$fxc_test"
    exit 1
  fi
  test -s "$fxc_test/t.dxbc"
  rm -rf "$fxc_test"
}
