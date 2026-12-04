#!/usr/bin/env bash
# Build and qualify the private Disposabl development snapshot on Boat.
set -euo pipefail

bun_version=1.4.5
agent_sim_ref=ec950df6ff5cabcd38726b9f59d3bc6987ef05b0
xtool_version=2.0.0-beta.2
xtool_sha=512fce299d48b0c59e7bd32787a07ecd018d61a529ed17757b9019d709a667fd
x86sim_version=0.8.1
x86sim_sha=b4b37b3a94c8cae9b414c4f7104e31db85a4eb9cca63240831f3420490fcb1ba
android_tools=17093898
android_tools_sha=c71a5ad028f8cd0ed744b0876beb0007f93d082a7ba3e215685bb2b6420da9d3
android_sdk=android-37.2
android_runtime=android-37.0
android_image="system-images;$android_runtime;default;x86_64"
android_build_tools=37.0.0
android_ndk=27.3.13750724
platform_tools_revision=37.0.3
emulator_revision=37.3.10
system_image_revision=6
platform_tools_archive=platform-tools_r37.0.3-linux.zip
platform_tools_sha1=e1579b288a7ae4e9bc28dedec6a154d78b3c04ed
emulator_archive=emulator-linux_x64-16970787.zip
emulator_sha1=5f7314368fc6c05c937f6991bb4106214dc389e7
android_image_archive=sys-img/android/x86_64-37.0_r06.zip
android_image_sha1=8842a57a6b146423debb46c1496a9c0986aa1b9e
runtime_build=24B8117
ios_model="${DISPOSABL_IOS_MODEL:-iPhone 17 Pro}"
ios_data=/opt/disposabl-devices/ios
startup_budget=150
builder_stop_budget=2700


patch_phone_script() {
  python3 - /opt/disposabl-devices/agent-sim/scripts/phone.sh <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
old = "X86SIM_* | A64_* | LP_* | VK_* | MESA_* | SIMFB_* | DSERVER_*)"
new = "X86SIM_* | A64_* | LP_* | VK_* | MESA_* | SIMFB_* | DSERVER_* | XDG_DATA_HOME | XDG_CACHE_HOME | AGENT_SIM_HOME)"
if new not in s:
    assert old in s, "Could not find passthrough line in phone.sh"
    s = s.replace(old, new, 1)
guard = '[[ ${X86SIM_HID:-1} != 0 ]] || return 0'
if guard not in s:
    assert "simhid_up() {\n" in s, "Could not find the agent-sim input probe"
    s = s.replace("simhid_up() {\n", f"simhid_up() {{\n\t{guard}\n", 1)
original = 'rr=$(runtime_root) || rr=\n\tpython3 -I - "$rr" "$DIR/data/Containers/Bundle/Application"'
replacement = """if [[ -r "${AGENT_SIM_LIVE_ROOM_SEED:-}" ]]; then
		cat "$AGENT_SIM_LIVE_ROOM_SEED" >> "$PENV"
		rr=
	else
		rr=$(runtime_root) || rr=
	fi
	python3 -I - "$rr" "$DIR/data/Containers/Bundle/Application"
""".rstrip()
if replacement not in s:
    assert original in s, "Could not find the runtime bundle discovery in phone.sh"
    s = s.replace(original, replacement, 1)
original = 'start)\n\tstop_phone\n\tfix_prefix'
replacement = '''start)
	# A cold sandbox has no Darling prefix or running phone to tear down.
	if [ "${AGENT_SIM_SKIP_COLD_STOP:-0}" != 1 ] || [ -e "$CACHE/a64prefix-$DEVICE" ] ||
		[ -e "$CACHE/a64prefix-$DEVICE.workdir" ] || systemctl --user is-active --quiet "$UNIT"; then
		stop_phone
	fi
	fix_prefix'''
if replacement not in s:
    assert original in s, "Could not find the phone startup cleanup in phone.sh"
    s = s.replace(original, replacement, 1)
p.write_text(s)
PY
}

prepare_ios() {
  echo "==> Preparing iOS with x86Sim $x86sim_version"
  patch_phone_script
  export AGENT_SIM_HOME=/opt/disposabl-devices/agent-sim-home
  export XDG_DATA_HOME="$ios_data"
  export X86SIM_DATA="$ios_data/x86sim"
  export XDG_CACHE_HOME=/var/tmp/disposabl-ios-build-xdg
  export X86SIM_CACHE=/var/tmp/disposabl-ios-build-xdg/x86sim
  export DEVICE=disposabl-duo MODEL="$ios_model"
  export FIDELITY=fast RUNTIME_BUILD="$runtime_build"
  export X86SIM_VERSION="$x86sim_version"
  export AGENT_SIM_PATCH_X86SIM=1
  export AGENT_SIM_HOST_MEMORY=1 AGENT_SIM_WATCH=0 X86SIM_HID=1
  mkdir -p "$X86SIM_DATA" "$X86SIM_CACHE"
  x86sim_root="$AGENT_SIM_HOME/x86sim-$x86sim_version"
  if [[ ! -x "$x86sim_root/AppRun" ]]; then
    curl -fsSL --retry 3 "https://github.com/x86sim/x86sim/releases/download/v$x86sim_version/x86sim-$x86sim_version-x86_64.AppImage" \
      -o "$work/x86sim.AppImage"
    printf '%s  %s\n' "$x86sim_sha" "$work/x86sim.AppImage" | sha256sum -c -
    chmod +x "$work/x86sim.AppImage"
    (cd "$work" && ./x86sim.AppImage --appimage-extract >/dev/null)
    mv "$work/squashfs-root" "$x86sim_root"
  fi
  local agent_scripts=/opt/disposabl-devices/agent-sim/scripts
  if ! bash "$agent_scripts/setup-vm.sh"; then
    echo "iPhone preparation failed. Stopping the builder's phone and retrying once." >&2
    bash "$agent_scripts/phone.sh" stop "$DEVICE" || true
    bash "$agent_scripts/setup-vm.sh"
  fi
  bash "$agent_scripts/phone.sh" stop "$DEVICE"
}

install_android_package() {
  local package=$1 archive=$2 sha1=$3 unpack="$work/android-package"
  local -a contents
  mkdir -p "$unpack" "$(dirname "$ANDROID_HOME/$package")"
  curl -fsSL --retry 3 --retry-all-errors --connect-timeout 15 "https://dl.google.com/android/repository/$archive" -o "$work/android-package.zip"
  printf '%s  %s\n' "$sha1" "$work/android-package.zip" | sha1sum -c -
  unzip -q -o "$work/android-package.zip" -d "$unpack"
  contents=("$unpack"/*)
  [[ ${#contents[@]} == 1 && -f "${contents[0]}/source.properties" ]]
  mv "${contents[0]}" "$ANDROID_HOME/$package"
  rm -f "$work/android-package.zip"
  rmdir "$unpack"
}

prepare_android_direct() (
  # A blank worker can start Android directly from Google's small set of
  # required archives. Build tools and device snapshots belong to other jobs.
  local work tools_pid emulator_pid image_pid pid failed=0
  local root=/opt/disposabl-devices
  export ANDROID_HOME="$root/android/sdk"
  export ANDROID_AVD_HOME="$root/android/avd"
  sudo -n install -d -m 0755 -o "$(id -u)" -g "$(id -g)" "$root" "$root/android"
  mkdir -p "$ANDROID_HOME" "$ANDROID_AVD_HOME/disposabl_android.avd"
  work=$(mktemp -d)
  trap 'rm -rf -- "$work"' EXIT
  install_direct_package() (
    work=$(mktemp -d "$work/package.XXXXXX")
    install_android_package "$@"
  )
  install_direct_package platform-tools "$platform_tools_archive" "$platform_tools_sha1" &
  tools_pid=$!
  install_direct_package emulator "$emulator_archive" "$emulator_sha1" &
  emulator_pid=$!
  install_direct_package "system-images/$android_runtime/default/x86_64" "$android_image_archive" "$android_image_sha1" &
  image_pid=$!
  for pid in "$tools_pid" "$emulator_pid" "$image_pid"; do
    wait "$pid" || failed=1
  done
  ((failed == 0))
  cat >"$ANDROID_AVD_HOME/disposabl_android.ini" <<INI
avd.ini.encoding=UTF-8
path=$ANDROID_AVD_HOME/disposabl_android.avd
target=$android_runtime
INI
  cat >"$ANDROID_AVD_HOME/disposabl_android.avd/config.ini" <<INI
AvdId=disposabl_android
avd.ini.displayname=Pixel 10 Pro
abi.type=x86_64
hw.cpu.arch=x86_64
tag.id=default
tag.display=Default Android System Image
image.sysdir.1=system-images/$android_runtime/default/x86_64/
hw.device.name=pixel_10_pro
hw.lcd.width=1280
hw.lcd.height=2856
hw.lcd.density=480
hw.ramSize=2048
hw.cpu.ncore=2
hw.gpu.enabled=yes
hw.gpu.mode=swiftshader_indirect
hw.audioInput=no
hw.audioOutput=no
disk.dataPartition.size=6G
INI
  touch "$root/android/always-cold"
  install_device_launcher
  "$HOME/.local/bin/disposabl-device" start-bg
)

android_revision() {
  sed -nE 's/^Pkg\.Revision[[:space:]]*=[[:space:]]*([0-9.]+)[[:space:]]*$/\1/p' "$ANDROID_HOME/$1/source.properties"
}

register_android_packages() {
  # SDK Manager normally writes package.xml alongside the contents of each ZIP.
  local package directory major minor micro
  for package in platform-tools emulator "build-tools/$android_build_tools" "ndk/$android_ndk"; do
    directory="$ANDROID_HOME/$package"
    [[ -d "$directory" ]] || continue
    IFS=. read -r major minor micro <<< "$(android_revision "$package")"
    [[ -n "$major" && -n "$minor" && -n "$micro" ]]
    cat > "$directory/package.xml" <<XML
<repo:repository xmlns:repo="http://schemas.android.com/repository/android/common/02"
 xmlns:generic="http://schemas.android.com/repository/android/generic/02"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <localPackage path="${package//\//;}" obsolete="false">
    <type-details xsi:type="generic:genericDetailsType"/>
    <revision><major>$major</major><minor>$minor</minor><micro>$micro</micro></revision>
    <display-name>$package</display-name>
  </localPackage>
</repo:repository>
XML
  done

  # Minor API levels need the current schema's platform and system image types.
  local platform="$ANDROID_HOME/platforms/$android_sdk"
  local image="$ANDROID_HOME/system-images/$android_runtime/default/x86_64"
  if [[ -d "$platform" ]]; then cat > "$platform/package.xml" <<XML
<repo:repository xmlns:repo="http://schemas.android.com/repository/android/common/02"
 xmlns:platform="http://schemas.android.com/sdk/android/repo/repository2/04"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <localPackage path="platforms;$android_sdk" obsolete="false">
    <type-details xsi:type="platform:platformDetailsType">
      <api-level>${android_sdk#android-}</api-level>
      <extension-level>24</extension-level>
      <base-extension>true</base-extension>
      <layoutlib api="15"/>
    </type-details>
    <revision><major>2</major></revision>
    <display-name>Android SDK Platform ${android_sdk#android-}</display-name>
  </localPackage>
</repo:repository>
XML
  fi
  cat > "$image/package.xml" <<XML
<repo:repository xmlns:repo="http://schemas.android.com/repository/android/common/02"
 xmlns:sysimg="http://schemas.android.com/sdk/android/repo/sys-img2/05"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <localPackage path="$android_image" obsolete="false">
    <type-details xsi:type="sysimg:sysImgDetailsType">
      <api-level>${android_runtime#android-}</api-level>
      <extension-level>22</extension-level>
      <base-extension>true</base-extension>
      <tag><id>default</id><display>Default Android System Image</display></tag>
      <abi>x86_64</abi>
      <abis>x86_64</abis>
    </type-details>
    <revision><major>$system_image_revision</major></revision>
    <display-name>Android x86_64 System Image</display-name>
  </localPackage>
</repo:repository>
XML
}

pack_phone_seed() (
  local source=$1 archive=/opt/disposabl-devices/ios-device-seed.sqsh
  local staged assets=data/private/var/MobileAsset/AssetsV2
  staged=$(mktemp "$archive.XXXXXX")
  trap 'rm -f -- "$staged"' EXIT
  # The training boot downloads offline Siri and Search models that the
  # apps service profile does not use. Keep the rest of the device seed.
  sudo -n mksquashfs "$source" "$staged" -comp zstd -Xcompression-level 3 \
    -b 131072 -processors "$(nproc)" -noappend -no-progress -wildcards \
    -e "$assets/com_apple_MobileAsset_UAF_Siri_Understanding*" \
       "$assets/com_apple_MobileAsset_UAF_SearchQueryUnderstanding*" || return
  sudo -n chown "$(id -u):$(id -g)" "$staged" || return
  test -s "$staged" && mv -f -- "$staged" "$archive"
)

repack_phone_seed() (
  local archive=$1 stage
  stage=$(mktemp -d /var/tmp/disposabl-phone-seed.XXXXXX)
  trap 'sudo -n umount "$stage/lower" 2>/dev/null || true; rm -rf -- "$stage"' EXIT
  cp --reflink=auto -- "$archive" "$stage/seed.sqsh"
  mkdir "$stage/lower"
  sudo -n mount -t squashfs -o loop,ro "$stage/seed.sqsh" "$stage/lower"
  pack_phone_seed "$stage/lower"
)

pack_immutable_tools() (
  local source=$1 archive=$2 staged
  [[ ! -s "$archive" ]] || return 0
  staged=$(mktemp "$archive.XXXXXX")
  trap 'rm -f -- "$staged"' EXIT
  sudo -n mksquashfs "$source" "$staged" -comp zstd -Xcompression-level 3 \
    -b 131072 -processors "$(nproc)" -noappend -no-progress
  sudo -n chown "$(id -u):$(id -g)" "$staged"
  unsquashfs -s "$staged" >/dev/null
  mv -f -- "$staged" "$archive"
  sudo -n rm -rf -- "$source"
  mkdir -p "$source"
)

pack_toolchain() {
  local root=/opt/disposabl-devices
  pack_immutable_tools "$HOME/.local/share/disposabl-exact-kit" "$root/exact-kit.sqsh"
  pack_immutable_tools "$root/android/sdk/ndk/$android_ndk" "$root/android-ndk.sqsh"
  printf '%s\n' "$android_ndk" > "$root/android-ndk-version.txt"
  if [[ -s "$root/ios-runtime-boot.bin" && ! -s "$root/ios-runtime-boot.sha256" ]]; then
    sha256sum "$root/ios-runtime-boot.bin" | cut -d " " -f1 > "$root/ios-runtime-boot.sha256"
  fi
  if [[ -d "$root/runtime-parts" ]]; then install_runtime_reader "$root/runtime-parts.py"; fi
}

prepare_boat_bake_tools() (
  local kit="$HOME/.local/share/disposabl-exact-kit"
  # The Exact producers embed the SDK and Hermes paths used to compile them.
  # Bake them once at the paths they will use in a restored Boat sandbox.
  . "$HOME/.local/share/exact-r2-kit/env.sh"
  cd "$kit/sdk"
  export CARGO_TARGET_DIR="$work/exact-host-tools" CARGO_BUILD_BUILD_DIR="$work/exact-host-tools"
  # The repack kit can contain hermesc without the native bundle. Exact forces
  # offline compilation, so populate its verified cache with its installer first.
  unset EXACT_REPACK_NO_RUST HERMES_LEAN_SYS_DIR HERMES_LEAN_SYS_DIR_x86_64_unknown_linux_gnu
  cargo run --locked --release --manifest-path vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml --
  cargo build --locked --release -p exact-bake -p exact-js-bake --bins
  install -m 0755 "$CARGO_TARGET_DIR/release/"{exact-bake,exact-js-bake} "$kit/tools/"
)

pack_android_quick_boot_memory() (
  local snapshot=/opt/disposabl-devices/android/avd/disposabl_android.avd/snapshots/default_boot
  local memory="$snapshot/ram.bin" archive="$snapshot/ram.bin.zst" parts="$snapshot/ram-parts" staged bytes
  if [[ -s "$parts/part-0000" ]]; then
    test -s "$snapshot/ram-size.txt"
    rm -f -- "$memory" "$archive"
    return
  fi
  staged=$(mktemp -d "$snapshot/ram-parts.XXXXXX")
  trap 'rm -rf -- "$staged"' EXIT
  if [[ -s "$memory" ]]; then
    bytes=$(stat -c %s "$memory")
    zstd -T2 -1 -q -c -- "$memory" | split -b 32M -d -a 4 - "$staged/part-"
  else
    test -s "$archive"
    bytes=$(<"$snapshot/ram-size.txt")
    split -b 32M -d -a 4 -- "$archive" "$staged/part-"
  fi
  cat -- "$staged"/part-* | zstd -tq
  printf '%s\n' "$bytes" > "$snapshot/ram-size.txt"
  test ! -e "$parts"
  mv -- "$staged" "$parts"
  rm -f -- "$memory" "$archive"
  printf 'Packed Android Quick Boot memory from %s bytes into %s parts\n' "$bytes" "$(find "$parts" -type f | wc -l)"
)

pack_device_state() {
  local root=/opt/disposabl-devices scratch="/var/tmp/disposabl-devices-$(id -u)"
  local runtime="$ios_data/x86sim/runtimes/$(<"$root/runtime-name.txt")"
  local phone="$ios_data/x86sim/var/device-a64-disposabl-duo" runtime_target runtime_root darling_root
  patch_phone_script
  pack_android_quick_boot_memory
  sudo -n rm -rf -- "$ios_data/x86sim/var/run-a64-device"
  runtime_target=$(readlink "$runtime/RuntimeRoot")
  [[ "$runtime_target" == extracted/*.simruntime/Contents/Resources/RuntimeRoot ]]
  runtime_root="$runtime/$runtime_target"
  install -m 0644 "${runtime_root%/Resources/RuntimeRoot}/Info.plist" "$root/ios-runtime-info.plist"
  if [[ ! -L "$runtime_root" ]]; then rmdir -- "$runtime_root"; fi
  ln -sfn -- "$scratch/ios-runtime/iOS.simruntime/Contents/Resources/RuntimeRoot" "$runtime_root"
  sed -i '/^ios-runtime-state=/d; /^device-state-recipe=/d; /^device-state-recipe-sha256=/d' "$root/versions.txt"
  printf '%s\n' "device-state-recipe=$DISPOSABL_RECIPE_COMMIT" \
    "device-state-recipe-sha256=$DISPOSABL_RECIPE_SHA256" 'ios-runtime-state=ephemeral' >> "$root/versions.txt"

  if [[ -f "$root/ephemeral-device-state" ]]; then
    if [[ -d "$root/ios-device-seed" ]]; then
      pack_phone_seed "$root/ios-device-seed"
      sudo -n rm -rf -- "$root/ios-device-seed"
    elif [[ -s "$root/ios-device-seed.sqsh" ]]; then
      repack_phone_seed "$root/ios-device-seed.sqsh"
    fi
    return
  fi
  darling_root=$(readlink -f /opt/x86sim/darling)
  [[ "$darling_root" == /opt/x86sim/darling-* ]]
  [[ -d "$phone" && ! -L "$phone" && ! -e "$root/ios-device-seed" ]]

  sudo -n rmdir -- "$darling_root"
  sudo -n ln -s "$scratch/ios-runtime/darling" "$darling_root"
  pack_phone_seed "$phone"
  sudo -n rm -rf -- "$phone"
  ln -s "$scratch/iphone-duo/device" "$phone"
  if [[ -d "$root/agent-sim-home/installs" ]]; then
    rmdir -- "$root/agent-sim-home/installs"
  fi
  ln -s "$scratch/iphone-duo/installs" "$root/agent-sim-home/installs"
  touch "$root/ephemeral-device-state"
  printf '%s\n' 'device-state=ephemeral' >> "$root/versions.txt"
}

pack() {
  AGENT_SIM_HOME=/opt/disposabl-devices/agent-sim-home
  X86SIM_DATA="$ios_data/x86sim"
  XDG_CACHE_HOME=/var/tmp/disposabl-ios-build-xdg
  X86SIM_CACHE=$XDG_CACHE_HOME/x86sim
  echo "==> Preserving AOT seed and Mesa shader cache"
  aot_image=$(find "$X86SIM_CACHE/jc-$runtime_build" -maxdepth 1 -name '*.aot' -type f -size +0c -print -quit)
  test -n "$aot_image"
  rm -rf /opt/disposabl-devices/x86sim-seed /opt/disposabl-devices/shader-cache
  mkdir -p /opt/disposabl-devices/x86sim-seed /opt/disposabl-devices/shader-cache
  grep ' agentsim-live-room$' "$X86SIM_CACHE/a64-penv" > /opt/disposabl-devices/x86sim-seed/live-room.txt
  for d in "$X86SIM_CACHE"/jc-*; do
    [[ -d "$d" ]] || continue
    base=$(basename "$d")
    mkdir -p "/opt/disposabl-devices/x86sim-seed/$base"
    for f in "$d"/*.aot*; do [[ -e "$f" ]] && cp -a "$f" "/opt/disposabl-devices/x86sim-seed/$base/"; done
  done
  [[ -d "$X86SIM_CACHE/metal-framework-extract" ]] && cp -a "$X86SIM_CACHE/metal-framework-extract" /opt/disposabl-devices/x86sim-seed/
  for d in mesa_shader_cache metal2vulkan; do
    [[ -d "$XDG_CACHE_HOME/$d" ]] && cp -a "$XDG_CACHE_HOME/$d" "/opt/disposabl-devices/shader-cache/$d"
  done
  tar --zstd -cf /opt/disposabl-devices/ios-shaders.tar.zst -C /opt/disposabl-devices/shader-cache .
  rm -rf -- /opt/disposabl-devices/shader-cache
  test -s /opt/disposabl-devices/x86sim-seed/live-room.txt
  sudo mksquashfs /opt/disposabl-devices/x86sim-seed /opt/disposabl-devices/seed.sqsh \
    -comp zstd -Xcompression-level 3 -b 1048576 -processors "$(nproc)" -noappend -no-progress
  sudo chown "$(id -u):$(id -g)" /opt/disposabl-devices/seed.sqsh
  rm -rf -- /opt/disposabl-devices/x86sim-seed

  echo "==> Pruning build trees & packing SquashFS images"
  rm -rf /opt/disposabl-devices/agent-sim-home/src /opt/disposabl-devices/agent-sim-home/build
  rm -rf -- "$AGENT_SIM_HOME/x86sim-$x86sim_version/usr/share/x86sim/darling"
  rm -rf -- "$X86SIM_DATA/app/$x86sim_version/darling"
  sudo -n rm -rf -- /var/tmp/disposabl-ios-build-xdg
  rm -f -- /tmp/android-cold.log

  runtime_dirs=("$X86SIM_DATA"/runtimes/*-"$runtime_build"-arm64)
  [[ ${#runtime_dirs[@]} == 1 && -d ${runtime_dirs[0]}/RuntimeRoot ]]
  rt_dir=${runtime_dirs[0]}
  rt_name=$(basename "$rt_dir")
  real_rr=$(readlink -f "$rt_dir/RuntimeRoot")
  test -x "$real_rr/usr/bin/defaults"
  sudo mksquashfs "$real_rr" /opt/disposabl-devices/runtime.sqsh \
    -comp zstd -Xcompression-level 3 -b 131072 -processors "$(nproc)" -noappend -no-progress
  sudo chown "$(id -u):$(id -g)" /opt/disposabl-devices/runtime.sqsh
  (
    cd /opt/disposabl-devices
    mkdir runtime-parts
    split -b 32M -d -a 4 runtime.sqsh runtime-parts/part-
    sha256sum runtime.sqsh | cut -d' ' -f1 > runtime-parts.sha256
    test "$(cat runtime-parts/part-* | sha256sum | cut -d' ' -f1)" = "$(cat runtime-parts.sha256)"
    stat -c %s runtime.sqsh > runtime-parts.bytes
    install_runtime_reader "$PWD/runtime-parts.py"
    rm runtime.sqsh
  )
  [[ "$real_rr" == "$rt_dir/"* ]] || { echo "Unexpected RuntimeRoot: $real_rr" >&2; exit 1; }
  sudo rm -rf -- "$real_rr" "$rt_dir/bundle"
  mkdir -p "$real_rr"

  darling_root=$(readlink -f /opt/x86sim/darling)
  [[ "$darling_root" == /opt/x86sim/darling-* && -s "$darling_root/.x86sim-complete" ]]
  sudo mksquashfs "$darling_root" /opt/disposabl-devices/darling.sqsh \
    -comp zstd -Xcompression-level 3 -b 131072 -processors "$(nproc)" -noappend -no-progress
  sudo chown "$(id -u):$(id -g)" /opt/disposabl-devices/darling.sqsh
  sudo rm -rf -- "$darling_root"
  sudo mkdir -p "$darling_root"
  echo "$rt_name" > /opt/disposabl-devices/runtime-name.txt
  ANDROID_HOME=/opt/disposabl-devices/android/sdk
  printf '%s\n' "$x86sim_version" > /opt/disposabl-devices/x86sim-version.txt
  {
    printf '%s\n' "exact=$DISPOSABL_EXACT_REF" "exact-kit=$DISPOSABL_EXACT_PREFIX" "agent-sim=$agent_sim_ref" "x86sim=$x86sim_version" "bun=$bun_version" "android-runtime=$android_image" "ios-model=$ios_model" "ios-build=$runtime_build" "ios-input=touch" "ios-runtime-layout=nbd-parts-32m" "ios-seed-layout=squashfs" "recipe=$DISPOSABL_RECIPE_COMMIT" "recipe-sha256=$DISPOSABL_RECIPE_SHA256"
    if [[ ${DISPOSABL_DEVICES_ONLY:-0} != 1 ]]; then printf '%s\n' "xtool=$xtool_version"; fi
    for component in cmdline-tools/latest platform-tools emulator "platforms/$android_sdk" "build-tools/$android_build_tools" "ndk/$android_ndk" "system-images/$android_runtime/default/x86_64"; do
      [[ -f "$ANDROID_HOME/$component/source.properties" ]] || continue
      printf '%s %s\n' "$component" "$(android_revision "$component")"
    done
  } | tee /opt/disposabl-devices/versions.txt
  pack_device_state
  if [[ ${DISPOSABL_DEVICES_ONLY:-0} != 1 ]]; then pack_toolchain; fi
}

bake_android_quick_boot() {
  local emu_pid booted i
  local adb="$ANDROID_HOME/platform-tools/adb"
  local avd_config="$ANDROID_AVD_HOME/disposabl_android.avd/config.ini"
  sed -i -e 's/^hw\.ramSize=.*/hw.ramSize=2048/' -e 's/^hw\.cpu\.ncore=.*/hw.cpu.ncore=2/' "$avd_config"
  "$adb" start-server
  nohup "$ANDROID_HOME/emulator/emulator" -avd disposabl_android -port 5558 \
    -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect \
    -no-snapshot-load -wipe-data > /tmp/android-cold.log 2>&1 </dev/null &
  emu_pid=$!
  booted=0
  for ((i = 0; i < 180; i++)); do
    if [[ "$(timeout 3 "$adb" -s emulator-5558 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n')" == 1 ]]; then
      booted=1
      break
    fi
    kill -0 "$emu_pid" 2>/dev/null || break
    sleep 1
  done
  if [[ "$booted" != 1 ]]; then
    tail -80 /tmp/android-cold.log >&2
    exit 1
  fi
  "$adb" -s emulator-5558 shell settings put global window_animation_scale 0
  "$adb" -s emulator-5558 shell settings put global transition_animation_scale 0
  "$adb" -s emulator-5558 shell settings put global animator_duration_scale 0
  "$adb" -s emulator-5558 shell settings put global stay_on_while_plugged_in 7
  "$adb" -s emulator-5558 emu kill || true
  wait "$emu_pid" || true
  "$adb" kill-server || true
  test -s "$ANDROID_AVD_HOME/disposabl_android.avd/snapshots/default_boot/ram.bin"
  touch /opt/disposabl-devices/android/quick-boot
  stat -c "Android Quick Boot RAM image: %s bytes" "$ANDROID_AVD_HOME/disposabl_android.avd/snapshots/default_boot/ram.bin"
}

prepare() {
  local java_package=openjdk-21-jdk-headless agent_cargo_home=${CARGO_HOME:-$HOME/.cargo}
  work=$(mktemp -d)
  if [[ ${DISPOSABL_DEVICES_ONLY:-0} == 1 ]]; then
    java_package=openjdk-21-jre-headless
    agent_cargo_home="$work/agent-sim-cargo"
  fi
  trap 'rm -rf -- "$work"' EXIT
  exec > >(tee /tmp/disposabl-setup.log) 2>&1
  echo "Boat setup recipe ${DISPOSABL_RECIPE_COMMIT:-unknown} sha256=${DISPOSABL_RECIPE_SHA256:-unknown}"
  t0=$SECONDS
  echo "==> Installing OS packages + Java 21 + Bun $bun_version"
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -yqq --no-install-recommends --no-upgrade \
    "$java_package" unzip zip zstd squashfs-tools python3 python3-pil python3-dnspython curl openssl jq \
    nbdkit nbdkit-plugin-python nbd-client \
    mesa-vulkan-drivers ffmpeg clang cmake ninja-build git libboost-dev \
    libpulse0 libnss3 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libasound2t64 \
    libgl1 libegl1 libxkbcommon0 libxcb-cursor0 ca-certificates >/dev/null
  sudo update-alternatives --set java /usr/lib/jvm/java-21-openjdk-amd64/bin/java >/dev/null 2>&1 || true
  sudo modprobe nbd nbds_max=4 max_part=0
  test -b /dev/nbd0
  export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
  export PATH="$JAVA_HOME/bin:$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

  if [[ "$(bun --version 2>/dev/null || true)" != "$bun_version" ]]; then
    export BUN_INSTALL="$HOME/.local"
    curl -fsSL --retry 3 https://bun.sh/install | bash -s "bun-v$bun_version" >/dev/null
  fi

  sudo mkdir -p /opt/disposabl-devices/{bin,android,agent-sim,agent-sim-home,x86sim-data/x86sim,x86sim-seed,shader-cache}
  sudo chown -R "$(id -u):$(id -g)" /opt/disposabl-devices

  if [[ ${DISPOSABL_DEVICES_ONLY:-0} != 1 ]]; then
    echo "==> Installing xtool $xtool_version"
    tmp_xt="$work/xtool"
    mkdir "$tmp_xt"
    curl -fsSL --retry 3 https://github.com/xtool-org/xtool/releases/download/$xtool_version/xtool-x86_64.AppImage -o "$tmp_xt/xtool.AppImage"
    printf '%s  %s\n' "$xtool_sha" "$tmp_xt/xtool.AppImage" | sha256sum -c -
    chmod +x "$tmp_xt/xtool.AppImage"
    (cd "$tmp_xt" && ./xtool.AppImage --appimage-extract >/dev/null)
    rm -rf /opt/disposabl-devices/xtool
    mv "$tmp_xt/squashfs-root" /opt/disposabl-devices/xtool
    ln -sfn /opt/disposabl-devices/xtool/AppRun /opt/disposabl-devices/bin/xtool
    sudo ln -sfn /opt/disposabl-devices/bin/xtool /usr/local/bin/xtool
    /opt/disposabl-devices/bin/xtool --version
    rm -rf "$tmp_xt"
  fi

  echo "==> Building agent-sim $agent_sim_ref"
  if ! command -v cargo >/dev/null 2>&1; then
    curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal >/dev/null
  fi
  agent_src="$work/agent-sim"
  git init -q "$agent_src"
  git -C "$agent_src" fetch --depth 1 https://github.com/Developing-Gamer/agent-sim.git "$agent_sim_ref"
  git -C "$agent_src" checkout -q FETCH_HEAD
  CARGO_HOME="$agent_cargo_home" cargo build --locked --release --manifest-path "$agent_src/Cargo.toml" --target-dir "$work/target"
  install -Dm755 "$work/target/release/agent-sim" /opt/disposabl-devices/agent-sim/bin/agent-sim
  cp -a "$agent_src"/{scripts,patches,hooks} /opt/disposabl-devices/agent-sim/

  echo "==> Installing Android $android_sdk SDK and $android_runtime Quick Boot AVD"
  ANDROID_HOME=/opt/disposabl-devices/android/sdk
  ANDROID_AVD_HOME=/opt/disposabl-devices/android/avd
  ANDROID_USER_HOME=/opt/disposabl-devices/android/user
  export ANDROID_HOME ANDROID_SDK_ROOT=$ANDROID_HOME ANDROID_AVD_HOME ANDROID_USER_HOME
  mkdir -p "$ANDROID_HOME/cmdline-tools" "$ANDROID_AVD_HOME" "$ANDROID_USER_HOME"
  curl -fsSL --retry 3 https://dl.google.com/android/repository/commandlinetools-linux-${android_tools}_latest.zip -o "$work/cmdline-tools.zip"
  printf '%s  %s\n' "$android_tools_sha" "$work/cmdline-tools.zip" | sha256sum -c -
  unzip -q -o "$work/cmdline-tools.zip" -d "$work/cmdline-unpack"
  rm -rf "$ANDROID_HOME/cmdline-tools/latest"
  mv "$work/cmdline-unpack/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm -rf "$work/cmdline-tools.zip" "$work/cmdline-unpack"
  { yes || true; } | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$ANDROID_HOME" --licenses >/dev/null
  # SDK Manager package names resolve to the latest revision, including for system images.
  # Install the exact Google repository archives used to qualify Quick Boot.
  install_android_package platform-tools "$platform_tools_archive" "$platform_tools_sha1"
  install_android_package emulator "$emulator_archive" "$emulator_sha1"
  if [[ ${DISPOSABL_DEVICES_ONLY:-0} != 1 ]]; then
    install_android_package "platforms/$android_sdk" platform-37.2_r02.zip d52b3062af96f7c4dfdca5a479cd1db33ae83762
    install_android_package "build-tools/$android_build_tools" build-tools_r37_linux.zip 70954e99f4c3d9d46ee70fa32624672fe7cd6ebe
    install_android_package "ndk/$android_ndk" android-ndk-r27d-linux.zip 22105e410cf29afcf163760cc95522b9fb981121
  fi
  install_android_package "system-images/$android_runtime/default/x86_64" "$android_image_archive" "$android_image_sha1"
  register_android_packages
  for package in "platform-tools:$platform_tools_revision" "emulator:$emulator_revision" "system-images/$android_runtime/default/x86_64:$system_image_revision"; do
    actual=$(android_revision "${package%:*}")
    [[ "$actual" == "${package##*:}" ]] || { echo "Unexpected revision of ${package%:*}: $actual (expected ${package##*:})" >&2; exit 1; }
  done
  avdmanager="$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"
  android_profile=pixel_6
  if [[ ${DISPOSABL_DEVICES_ONLY:-0} == 1 ]] && "$avdmanager" list device -c | grep -Fx 'pixel_10_pro' >/dev/null; then
    android_profile=pixel_10_pro
  fi
  "$avdmanager" create avd --force -n disposabl_android -k "$android_image" --device "$android_profile" <<< no
  echo "Android hardware profile: $android_profile"
  avd_config="$ANDROID_AVD_HOME/disposabl_android.avd/config.ini"
  sed -i -E '/^(hw\.(ramSize|cpu\.ncore|gpu\.(enabled|mode)|audio(Input|Output))|fastboot\.(forceColdBoot|forceFastBoot))=/d' "$avd_config"
  cat >> "$avd_config" <<'INI'
hw.ramSize=2048
hw.cpu.ncore=2
hw.gpu.enabled=yes
hw.gpu.mode=swiftshader_indirect
fastboot.forceColdBoot=no
fastboot.forceFastBoot=yes
hw.audioInput=no
hw.audioOutput=no
INI
  bake_android_quick_boot

  if [[ ${DISPOSABL_DEVICES_ONLY:-0} != 1 ]]; then
    echo "==> Installing published Exact kit $DISPOSABL_EXACT_REF"
    prepare_exact
    test -f "$HOME/.local/share/disposabl-exact-kit/.web-tools-ready"
    test "$(cat "$HOME/.local/share/disposabl-exact-kit/EXACT_REF")" = "$DISPOSABL_EXACT_REF"
    echo "==> Building Exact host tools for the Boat SDK paths"
    prepare_boat_bake_tools
    "$HOME/.local/bin/exact" --help >/dev/null
  else
    rm -rf -- "$ANDROID_HOME/cmdline-tools"
  fi

  prepare_ios
  pack
  if [[ ${DISPOSABL_DEVICES_ONLY:-0} == 1 ]]; then
    printf 'android-profile=%s\n' "$android_profile" >> /opt/disposabl-devices/versions.txt
    install_device_launcher
  fi

  echo "==> Prepared disposabl-devices in $((SECONDS - t0))s"
}
if [[ ${1:-} == prepare ]]; then
  prepare
  exit 0
fi

if [[ ${1:-} == prepare-android-direct ]]; then
  prepare_android_direct
  exit 0
fi

if [[ ${1:-} == pack-device-state || ${1:-} == pack-toolchain ]]; then
  # The publisher signals after Boat confirms the template's files are restored.
  deadline=$((SECONDS + 600))
  until [[ -f /tmp/disposabl-system-files-restored ]]; do
    if ((SECONDS >= deadline)); then
      echo "System files did not finish restoring before packing device state." >&2
      exit 1
    fi
    sleep 2
  done
  if [[ $1 == pack-toolchain ]]; then
    pack_toolchain
    exit 0
  fi
  export ANDROID_HOME=/opt/disposabl-devices/android/sdk
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
  export ANDROID_AVD_HOME=/opt/disposabl-devices/android/avd
  export ANDROID_USER_HOME=/opt/disposabl-devices/android/user
  config="$ANDROID_AVD_HOME/disposabl_android.avd/config.ini"
  if ! grep -Fxq 'hw.ramSize=2048' "$config" || ! grep -Fxq 'hw.cpu.ncore=2' "$config"; then
    bake_android_quick_boot
  fi
  pack_device_state
  exit 0
fi

snapshot_metadata() {
  local source
  source=$(boat info "$1" --json)
  jq -er '.sandbox | {state, hydrated, holdsCreatorLogins, stop: .stop.status}' <<<"$source"
}

wait_stopped() {
  local id=$1 timeout=${2:-900} state
  local deadline=$((SECONDS + timeout))
  boat stop "$id" >/dev/null
  while (( SECONDS < deadline )); do
    state=$(snapshot_metadata "$id")
    if jq -e '.state == "stopped" and .stop == "completed"' <<<"$state" >/dev/null; then
      return 0
    fi
    if jq -e '.state == "error" or .stop == "failed"' <<<"$state" >/dev/null; then break; fi
    sleep 3
  done
  echo "Boat failed to save a clean stop snapshot for $id" >&2
  snapshot_metadata "$id" >&2 || true
  return 1
}

wait_setup() {
  local id=$1 deadline=$((SECONDS + 5400)) state
  while ((SECONDS < deadline)); do
    state=$(boat info "$id" --json | jq -r '.sandbox.setupStatus')
    case "$state" in
      done)
        boat exec --stream "$id" -- cat /tmp/disposabl-setup.log
        return 0
        ;;
      failed)
        boat exec --stream "$id" -- tail -100 /tmp/disposabl-setup.log || true
        boat info "$id" --json | jq -r '.sandbox.setupError' >&2
        return 1
        ;;
    esac
    sleep 10
  done
  echo "Boat setup did not finish for $id" >&2
  return 1
}

ready_id() {
  jq -ers 'map(select(.event == "ready") | .id) | first // error("Boat did not become ready")' "$1"
}

wait_for_device_shell() {
  local phase=$1 started=$2 target state log deadline
  shift 2
  deadline=$((started + 180))
  log="$local_work/$phase-sandbox.jsonl"
  launch_log=$log
  "$@" >"$log" 2>&1 &
  launch_client=$!
  while ((SECONDS < deadline)); do
    target=$(jq -Rrs 'split("\n") | map(fromjson? | select(.event == "accepted" or .event == "created")) | first.id // empty' "$log")
    if [[ -n "$target" ]]; then
      test_box=$target
      state=$(boat info "$test_box" --json | jq -r '.sandbox.state // empty') || state=
      case "$state" in
        ready|idle|running)
          echo "$phase Boat API ready in $((SECONDS - started))s from request"
          # The CLI separately waits for its own connection. Convex launches at API readiness.
          if jobs -pr | grep -Fxq -- "$launch_client"; then kill "$launch_client" 2>/dev/null || true; fi
          wait "$launch_client" 2>/dev/null || true
          launch_client=
          cat "$log"
          return 0
          ;;
      esac
    elif ! kill -0 "$launch_client" 2>/dev/null; then
      break
    fi
    sleep 1
  done
  cat "$log" >&2
  echo "$phase sandbox did not become ready through the Boat API." >&2
  return 1
}

launch_qualification_devices() {
  local phase=$1 started=$2 check=$3 attempt
  local log="$local_work/$phase-launch.jsonl"
  for attempt in 1 2 3 4 5; do
    if boat exec --timeout 30 --stream --json "$test_box" -- bash -c "$(cat "$check" "$local_work/start.sh")" >"$log" 2>&1; then
      echo "$phase device launcher confirmed in $((SECONDS - started))s from request"
      return 0
    fi
    if ((attempt == 5)) || ! grep -Eq 'sandbox_starting|sandbox_not_ready|sandbox_direct_failed' "$log"; then break; fi
    sleep "$attempt"
  done
  cat "$log" >&2
  return 1
}

measure_devices() {
  local id=$1 started=$2 phase=$3 ready
  if ! boat exec --timeout "$((startup_budget + 40))" --stream --json "$id" -- bash -c '
    set -euo pipefail
    device="$HOME/.local/bin/disposabl-device"
    started=$SECONDS
    android= ios=
    while true; do
      if [[ -z $android ]] && "$device" android status >/dev/null 2>&1; then
        android=$((SECONDS - started))
        echo "Android package manager ready (observed ${android}s after shell probe started)"
      fi
      if [[ -z $ios ]] && timeout 2 "$device" iphone-duo ready >/dev/null 2>&1; then
        ios=$((SECONDS - started))
        echo "iPhone home, touch and app service ready (observed ${ios}s after shell probe started)"
      fi
      if [[ -n $android && -n $ios ]] &&
        "$device" android status >/dev/null 2>&1 && timeout 3 "$device" iphone-duo ready; then
        break
      fi
      if ((SECONDS - started >= $4)); then
        cache="/var/tmp/disposabl-devices-$(id -u)"
        tail -n 60 "$cache"/*-boot.log "$cache/ios-runtime/nbdkit.log" 2>/dev/null || true
        if [[ -f "$cache/xdg-cache/x86sim/rings/x86sim-a64-disposabl-duo-simfb.ring" ]]; then echo "iPhone framebuffer ring created"; fi
        if [[ -S "$3/x86sim/var/device-a64-disposabl-duo/data/simhid.sock" ]]; then echo "iPhone touch socket created"; fi
        tail -20 "$3/x86sim/var/device-a64-disposabl-duo/data/var/log/x86sim-openurl.log" 2>/dev/null || true
        grep -Ei "loading snapshot|snapshot.*(failed|loaded)|successfully loaded snapshot" "$cache/android/emulator.log" 2>/dev/null | tail -12 || true
        journalctl --user --unit disposabl-iphone-boot --unit disposabl-iphone-runtime \
          --unit agent-sim-phone-disposabl-duo --no-pager -n 25 2>/dev/null || true
        exit 1
      fi
      sleep 1
    done
    echo BOAT_DEVICES_READY
    grep -F "Successfully loaded snapshot" /var/tmp/disposabl-devices-"$(id -u)"/android/emulator.log
    root=/opt/disposabl-devices
    android_seed="$root/android/avd/disposabl_android.avd/snapshots/default_boot"
    if [[ -s "$android_seed/ram.bin.zst" || -s "$android_seed/ram-parts/part-0000" ]]; then
      memory="/var/tmp/disposabl-devices-$(id -u)/android/avd/disposabl_android.avd/snapshots/default_boot/ram.bin"
      test "$(findmnt -nr -o FSTYPE -M "$memory")" = tmpfs
    fi
    cat "$root/versions.txt"
    grep -Fx "ios-input=touch" "$root/versions.txt"
    device_data="$3/x86sim/var/device-a64-disposabl-duo"
    test "$(cat "$device_data/model")" = "$1"
    [[ $(cat "$device_data/runtime") == *-"$2"-arm64 ]]
    status=$("$device" iphone-duo aot-status)
    image=$(jq -er .image <<<"$status")
    [[ "$image" =~ ^[a-zA-Z0-9_.-]+\.aot$ ]]
    jq -e ".image_present and (.translator_mismatch == null)" <<<"$status" >/dev/null
    springboard_aot=0
    for pid in $(pgrep -x SpringBoard); do
      if grep -Fq -- "/$image" "/proc/$pid/maps" 2>/dev/null; then springboard_aot=1; break; fi
    done
    test "$springboard_aot" = 1
    scratch="/var/tmp/disposabl-devices-$(id -u)"
    if grep -Fqx "ios-runtime-layout=nbd-parts-32m" "$root/versions.txt"; then
      test -s "$root/runtime-parts.sha256"
      test "$(findmnt -nr -o SOURCE,FSTYPE -M "$scratch/ios-runtime/lower")" = "/dev/nbd0 squashfs"
    fi
    seed="$scratch/ios-stage/seed/jc-$2/$image"
    cache="$scratch/xdg-cache/x86sim/jc-$2/$image"
    test -s "$seed"
    test "$(readlink -f "$cache")" = "$seed"
    if grep -Fqx "ios-seed-layout=squashfs" "$root/versions.txt"; then
      test "$(findmnt -nr -o FSTYPE -M "$scratch/ios-stage/seed")" = squashfs
    fi
    if [[ -f "$root/ephemeral-device-state" ]]; then
      runtime_root="$scratch/ios-runtime/root"
      if [[ -s "$root/ios-runtime-info.plist" ]]; then
        runtime_root="$scratch/ios-runtime/iOS.simruntime/Contents/Resources/RuntimeRoot"
        cmp "$root/ios-runtime-info.plist" "${runtime_root%/Resources/RuntimeRoot}/Info.plist"
      fi
      test "$(findmnt -nr -o FSTYPE -M "$scratch/android/avd")" = overlay
      test "$(findmnt -nr -o FSTYPE -M "$scratch/iphone-duo/device")" = overlay
      test "$(findmnt -nr -o FSTYPE -M "$runtime_root")" = overlay
      test "$(readlink "$device_data")" = "$scratch/iphone-duo/device"
      test "$(readlink -f "$3/x86sim/runtimes/$(<"$root/runtime-name.txt")/RuntimeRoot")" = "$runtime_root"
      test "$(readlink -f /opt/x86sim/darling)" = "$scratch/ios-runtime/darling"
      if [[ -s "$root/ios-device-seed.sqsh" ]]; then
        test "$(findmnt -nr -o FSTYPE -M "$scratch/iphone-duo/device-layer/lower")" = squashfs
      fi
      if [[ -s "$root/ios-launch-services-seed.tar.zst" ]]; then
        test -f "$scratch/iphone-duo/launch-services-seeded"
      fi
      test ! -e "$scratch/android/avd/.qualification-device-state"
      test ! -e "$device_data/data/.qualification-device-state"
      test ! -e "$scratch/android/avd-layer/.qualification-device-state"
      test ! -e "$scratch/iphone-duo/device-layer/.qualification-device-state"
      if grep -Fqx 'ios-runtime-state=ephemeral' "$root/versions.txt"; then
        test -s "$scratch/iphone-duo/runtime-state/launchd.log"
        test ! -d "$3/x86sim/var/run-a64-device"
      fi
      echo "Android and iPhone booted from clean device state in scratch storage"
    fi
    if [[ "$5" == Fresh ]]; then
      test ! -e "$HOME/.local/share/exact-boat"
      test ! -e "$root/exact-kit.sqsh"
      grep -Fxq "android-profile=pixel_10_pro" "$root/versions.txt"
    else
      xtool --version
    fi
  ' boat-device-qualification "$ios_model" "$runtime_build" "$ios_data" "$startup_budget" "$phase" | tee "$local_work/$phase.jsonl" |
    while IFS= read -r frame; do
      if [[ "$frame" == *'Android package manager ready'* ]]; then
        echo "$phase Android ready in $((SECONDS - started))s from request"
      fi
      if [[ "$frame" == *'iPhone home, touch and app service ready'* ]]; then
        echo "$phase iPhone ready in $((SECONDS - started))s from request"
      fi
      if [[ "$frame" == *'BOAT_DEVICES_READY'* && ! -e "$local_work/$phase.ready" ]]; then
        printf '%s\n' "$((SECONDS - started))" > "$local_work/$phase.ready"
      fi
      printf '%s\n' "$frame"
    done; then
    echo "$phase device qualification failed" >&2
    boat info "$id" --json |
      jq -c '.sandbox | {state, hydrated, hydration, setupStatus, setupError}' >&2 || true
    return 1
  fi
  read -r ready < "$local_work/$phase.ready"
  echo "$phase both devices verified in ${ready}s"
  ((ready < startup_budget))
}

verify_mobile_fixtures() {
  local sandbox=$1 phase=$2 fixtures=$3 started=$4 artifact platform pid failed=0
  local remote=/tmp/disposabl-mobile-fixtures
  local game=tennis marker=TENNIS
  local -a artifacts=(paperstack.apk Paperstack.app.tar.gz) jobs=()
  if [[ -s "$fixtures/star-catch.apk" && -s "$fixtures/StarCatch.app.tar.gz" ]]; then
    game=star-catch
    marker=STAR_CATCH
    artifacts+=(star-catch.apk StarCatch.app.tar.gz)
  else
    artifacts+=(tennis.apk Tennis.app.tar.gz)
  fi

  (cd "$fixtures" && shasum -a 256 "${artifacts[@]}") > "$local_work/sha256sums" || return
  boat exec "$sandbox" -- bash -c 'test ! -e "$1/sha256sums" && mkdir -p "$1"' boat-mobile "$remote" >/dev/null || return
  local -a sources=("$local_work/sha256sums")
  for artifact in "${artifacts[@]}"; do
    sources+=("$fixtures/$artifact")
  done
  if [[ -n ${BOAT_FIXTURE_UPLOAD_API_KEY:-${BOAT_API_KEY:-}} ]]; then
    bun "$script_dir/upload-fixtures.ts" "$sandbox" "$remote" "${sources[@]}" || return
  else
    for artifact in "${sources[@]}"; do
      boat scp "$artifact" "$sandbox:$remote/${artifact##*/}" &
      jobs+=("$!")
    done
    for pid in "${jobs[@]}"; do wait "$pid" || failed=1; done
    ((failed == 0)) || return 1
  fi
  boat exec "$sandbox" -- bash -c 'cd "$1" && sha256sum -c sha256sums' boat-mobile "$remote" || return

  jobs=()
  for platform in android ios; do
    (
      local app_elapsed
      boat exec --timeout 420 --stream --json "$sandbox" -- bash -c "$(cat "$script_dir/verify-mobile.sh")" \
        boat-mobile "$platform" "$remote" "/tmp/disposabl-mobile-evidence/$phase" "$game" "$phase" "$startup_budget" \
        | tee "$local_work/$phase-$platform.jsonl" | while IFS= read -r frame; do
          printf '%s\n' "$frame"
          case "$frame" in
            *BOAT_SMOKE_*_PAPERSTACK*)
              app_elapsed=$((SECONDS - started))
              printf '%s\n' "$app_elapsed" > "$local_work/$phase-$platform.app-ready"
              echo "$phase $platform app interaction verified in ${app_elapsed}s from request"
              ;;
            *BOAT_SMOKE_*_"$marker"*) echo "$phase $platform game interaction verified in $((SECONDS - started))s from request" ;;
          esac
        done || exit 1
      jq -es --arg platform "$platform" --arg game "$marker" '
        (map(select(.type == "stdout") | .data) | join("") | split("\n")) as $lines
        | ("BOAT_SMOKE_" + ($platform | ascii_upcase) + "_") as $prefix
        | any(.[]; .type == "exit" and .exitCode == 0)
          and all(["PAPERSTACK", $game][]; . as $app | $lines | index($prefix + $app) != null)
      ' "$local_work/$phase-$platform.jsonl" >/dev/null || exit 1
      read -r app_elapsed < "$local_work/$phase-$platform.app-ready" || exit 1
      if ((app_elapsed >= startup_budget)); then
        echo "$phase $platform app interaction exceeded the ${startup_budget}s startup deadline" >&2
        exit 1
      fi
    ) &
    jobs+=("$!")
  done
  for pid in "${jobs[@]}"; do wait "$pid" || failed=1; done
  ((failed == 0))
}

verify_resumed_workspace() {
  local sandbox=$1 started=$2 remaining elapsed
  remaining=$((startup_budget - (SECONDS - started)))
  ((remaining > 0)) || return 1
  boat exec --timeout "$remaining" --stream "$sandbox" -- bash -c '
    set -eu
    cd "$HOME/disposabl-workspaces/boat-qualification"
    sha256sum -c .git/qualification-files
    test "$(git show HEAD:app.txt)" = "committed source"
    test "$(git show :settings.txt)" = "staged settings edit"
    test "$(git status --porcelain --untracked-files=all)" = "$(printf " M app.txt\nM  settings.txt\n?? assets/untracked.bin")"
    test "$("$HOME/.local/bin/boat-qualification-user-tool")" = restored-user-tool
    test "$(cat .git/qualification-boot-id)" != "$(cat /proc/sys/kernel/random/boot_id)"
    echo "Workspace files, Git history, index and user-installed tool survived a cold resume"
  ' || return
  elapsed=$((SECONDS - started))
  echo "Resume workspace verified in ${elapsed}s from request"
  ((elapsed < startup_budget))
}

verify_created_workspace() {
  local started=$1 elapsed
  boat exec --timeout 180 --stream "$test_box" -- bash -c '
    set -eu
    directory="$HOME/disposabl-workspaces/boat-qualification"
    mkdir -p "$directory"
    cd "$directory"
    git init -q
    printf "committed source\n" > app.txt
    printf "original settings\n" > settings.txt
    git add app.txt settings.txt
    git -c user.name=Boat -c user.email=boat@example.invalid commit -qm Initial
    printf "unstaged source edit\n" >> app.txt
    printf "staged settings edit\n" > settings.txt
    git add settings.txt
    mkdir -p assets
    head -c 4096 /dev/urandom > assets/untracked.bin
    mkdir -p "$HOME/.local/bin"
    printf "#!/bin/sh\necho restored-user-tool\n" > "$HOME/.local/bin/boat-qualification-user-tool"
    chmod +x "$HOME/.local/bin/boat-qualification-user-tool"
    cat /proc/sys/kernel/random/boot_id > .git/qualification-boot-id
    sha256sum app.txt settings.txt assets/untracked.bin > .git/qualification-files
  ' || return
  elapsed=$((SECONDS - started))
  echo "Create workspace verified in ${elapsed}s from request"
  ((elapsed < startup_budget))
}

qualify() {
  local source=$1 environment=${2:-} fixtures=${3:-} started create_status=0 resume_status=0 stop_started workspace_probe toolchain_probe mobile_probe=
  local -a env_args=(--no-env)
  if [[ -n "$environment" ]]; then env_args=(--environment "$environment"); fi
  started=$SECONDS
  wait_for_device_shell Create "$started" boat new --type large "${env_args[@]}" --ttl 1800 \
    --name disposabl-devices-qualification --from "$source" --setup-file "$local_work/start.sh" --json
  verify_created_workspace "$started" &
  workspace_probe=$!
  if ! launch_qualification_devices Create "$started" "$local_work/check-create.sh"; then
    wait "$workspace_probe" || true
    return 1
  fi
  verify_toolchain "$test_box" "$started" Create &
  toolchain_probe=$!
  if [[ -n "$fixtures" ]]; then
    verify_mobile_fixtures "$test_box" Create "$fixtures" "$started" &
    mobile_probe=$!
  fi
  measure_devices "$test_box" "$started" Create || create_status=$?
  wait "$workspace_probe" || create_status=1
  wait "$toolchain_probe" || create_status=1
  if [[ -n "$mobile_probe" ]]; then wait "$mobile_probe" || create_status=1; fi

  boat exec --timeout 30 --stream "$test_box" -- bash -c '
    set -eu
    if [[ -f /opt/disposabl-devices/ephemeral-device-state ]]; then
      scratch="/var/tmp/disposabl-devices-$(id -u)"
      for layer in "$scratch/android/avd-layer" "$scratch/iphone-duo/device-layer"; do
        if [[ -d "$layer" ]]; then touch "$layer/.qualification-device-state"; fi
      done
    fi
  '
  stop_started=$SECONDS
  wait_stopped "$test_box"
  echo "Workspace stop snapshot completed in $((SECONDS - stop_started))s from stop request"
  qualify_released_resume "$environment" "$fixtures" || resume_status=$?
  ((create_status == 0 && resume_status == 0)) || return 1
  verify_agent_credential "$environment"
}

qualify_released_resume() {
  local environment=$1 fixtures=$2 retention_wait=${3:-605} retained_until started workspace_probe toolchain_probe mobile_probe= resume_status=0
  local -a env_args=(--no-env)
  if [[ -n "$environment" ]]; then env_args=(--environment "$environment"); fi
  # Boat may retain the VM for ten minutes after stop completes.
  retained_until=$((SECONDS + retention_wait))
  echo "Waiting past Boat’s ten-minute retention window for $test_box"
  while ((SECONDS < retained_until)); do sleep 5; done

  started=$SECONDS
  wait_for_device_shell Resume "$started" boat resume "$test_box" "${env_args[@]}" --type large --ttl 1800 --no-wait --json || return
  verify_resumed_workspace "$test_box" "$started" &
  workspace_probe=$!
  if ! launch_qualification_devices Resume "$started" "$local_work/check-resume.sh"; then
    wait "$workspace_probe" || true
    return 1
  fi
  verify_toolchain "$test_box" "$started" Resume &
  toolchain_probe=$!
  if [[ -n "$fixtures" ]]; then
    verify_mobile_fixtures "$test_box" Resume "$fixtures" "$started" &
    mobile_probe=$!
  fi
  measure_devices "$test_box" "$started" Resume || resume_status=$?
  wait "$workspace_probe" || resume_status=1
  wait "$toolchain_probe" || resume_status=1
  if [[ -n "$mobile_probe" ]]; then wait "$mobile_probe" || resume_status=1; fi
  ((resume_status == 0))
}

verify_agent_credential() {
  local environment=$1
  if [[ -n "$environment" ]]; then
    boat prompt "$test_box" --provider codex --model gpt-6.2-sol --ultrafast --new --json \
      "Reply with BOAT_SNAPSHOT_OK and take no other action." > "$local_work/codex-smoke.jsonl" || return
    jq -es '(map(select(.event == "text_delta") | .data.text) | join("") | test("^\\s*BOAT_SNAPSHOT_OK\\s*$")) and
      any(.[]; .event == "done" and .data.status == "finished")' "$local_work/codex-smoke.jsonl" >/dev/null || return
    echo "Codex Ultrafast completed a smoke prompt in $environment"
  fi
}

verify_toolchain() {
  local id=$1 started=$2 phase=$3 remaining elapsed
  remaining=$((startup_budget - (SECONDS - started)))
  ((remaining > 0)) || return 1
  boat exec --timeout "$remaining" --stream "$id" -- bash -c "$(cat "$local_work/bootstrap-exact.sh")" || return
  remaining=$((startup_budget - (SECONDS - started)))
  ((remaining > 0)) || return 1
  boat exec --timeout "$remaining" --stream "$id" -- bash -c '
    set -eu
    export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
    if [[ -s /opt/disposabl-devices/exact-kit.sqsh ]]; then
      ndk=$(cat /opt/disposabl-devices/android-ndk-version.txt)
      "/opt/disposabl-devices/android/sdk/ndk/$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/clang" --version
    fi
    exact --help >/dev/null
    . "$HOME/.local/share/exact-r2-kit/env.sh"
    grep -Fx "exact=$EXACT_REF" /opt/disposabl-devices/versions.txt
    [[ -z $1 || $EXACT_REF == "$1" ]]
    test -s "$EXACT/scripts/exact.mjs"
    test -f "$EXACT_R2_KIT/.web-tools-ready"
    test -x "$EXACT_BAKE_TOOL"
    test -x "$EXACT_GRAPH_TOOL"
    workspace=$(mktemp -d /tmp/disposabl-host-tool-check.XXXXXX)
    trap "rm -rf -- \"$workspace\"" EXIT
    cat > "$workspace/app.contract" <<CONTRACT
component App
  resource message = message() as shape string
  view
    text message
CONTRACT
    cat > "$workspace/app.ts" <<APP
export const appId = "dev.disposabl.boat.toolcheck";
export const grants = "";
export const answer = () => "Boat tool check";
APP
    cd "$EXACT"
    EXACT_UPDATE_TRUST=development "$EXACT_BAKE_TOOL" "$workspace" --out "$workspace/baked" >/dev/null
    test -s "$workspace/baked/app.hbc"
    test -s "$workspace/baked/app.plan"
    bun --version
    java -version
    cargo --version
    adb version
    xtool --version
    echo "Exact and its build tools are ready"
  ' toolchain-qualification "${EXACT_REF:-}" || return
  elapsed=$((SECONDS - started))
  echo "$phase Exact toolchain verified in ${elapsed}s from request"
  ((elapsed < startup_budget))
}

require_private_snapshot_name() {
  local shares
  if shares=$(boat snapshot shares "$1" --json 2>&1); then
    jq -e 'all(.shares[]; .status != "active")' <<<"$shares" >/dev/null || {
      echo "Remove active share codes for $1 before replacing it" >&2
      return 1
    }
  else
    jq -e '.code == "not_found"' <<<"$shares" >/dev/null || { echo "$shares" >&2; return 1; }
  fi
}

package_native_setup() {
  local source=$1 target=$2 bytes
  {
    cat <<'BOOTSTRAP'
#!/usr/bin/env bash
set -euo pipefail
recipe=$(mktemp)
trap 'rm -f -- "$recipe"' EXIT
base64 --decode <<'DISPOSABL_SETUP' | gzip -dc > "$recipe"
BOOTSTRAP
    gzip -n -c "$source" | base64 | fold -w 76
    printf '\nDISPOSABL_SETUP\nbash "$recipe" "$@"\n'
  } > "$target"
  bytes=$(wc -c < "$target")
  if ((bytes > 65536)); then
    echo "Packaged Boat setup exceeds 64 KiB (${bytes} bytes)." >&2
    return 1
  fi
  echo "Packaged Boat setup in ${bytes} bytes"
}

if [[ ${1:-} == pack-devices-pilot-setup ]]; then
  script_dir=$(cd "$(dirname "$0")" && pwd)
  output=${2:?Expected the path for the packaged Boat pilot setup file}
  source=$(mktemp)
  trap 'rm -f -- "$source"' EXIT
  (cd "$script_dir" && bun -e 'import { leanDeviceSetupScript } from "./devices.ts"; process.stdout.write(leanDeviceSetupScript)') > "$source"
  package_native_setup "$source" "$output"
  exit
fi

if [[ ${1:-} == pack-devices-setup || ${1:-} == pack-android-direct-setup ]]; then
  script_dir=$(cd "$(dirname "$0")" && pwd)
  output=${2:?Expected the path for the packaged Boat setup file}
  source=$(mktemp)
  trap 'rm -f -- "$source"' EXIT
  {
    printf '#!/usr/bin/env bash\n'
    printf 'DISPOSABL_DEVICES_ONLY=1\nDISPOSABL_EXACT_REF=none\nDISPOSABL_EXACT_PREFIX=none\n'
    printf 'DISPOSABL_IOS_MODEL=%q\n' "iPhone 17"
    printf 'DISPOSABL_RECIPE_COMMIT=%q\n' "$(git -C "$script_dir" rev-parse HEAD)"
    printf 'DISPOSABL_RECIPE_SHA256=%q\n' "$(shasum -a 256 "$script_dir/setup.sh" | awk '{print $1}')"
    printf "install_runtime_reader() {\n  cat > \"\$1\" <<'DISPOSABL_RUNTIME_READER'\n"
    cat "$script_dir/runtime-parts.py"
    printf '\nDISPOSABL_RUNTIME_READER\n}\n'
    printf 'install_device_launcher() (\n'
    (cd "$script_dir" && bun -e 'import { deviceInstallScript } from "./devices.ts"; process.stdout.write(deviceInstallScript)')
    printf ')\n'
    if [[ $1 == pack-android-direct-setup ]]; then
      printf 'set -- prepare-android-direct\n'
    else
      printf 'set -- prepare\n'
    fi
    tail -n +2 "$script_dir/setup.sh"
  } > "$source"
  package_native_setup "$source" "$output"
  exit
fi

package_training_setup() (
  local validate_script=$1 launcher_script=$2 output=$3 recipe
  recipe=$(mktemp)
  trap 'rm -f "$recipe"' EXIT
  {
    printf '#!/usr/bin/env bash\n'
    printf 'validate_training_image() (\n'
    cat "$validate_script"
    printf '\n)\n'
    printf 'install_restore_launcher() (\n'
    tail -n +2 "$launcher_script"
    printf '\n)\n'
    printf 'android_runtime=%q\nruntime_build=%q\n' "$android_runtime" "$runtime_build"
    printf 'bake_ios_boot_cache() {\npython3 - "$@" <<'\''DISPOSABL_NBD_READS'\''\n'
    cat "$script_dir/runtime-reads.py"
    printf '\nDISPOSABL_NBD_READS\n}\n'
    printf 'install_trained_runtime_reader() {\ncat > "$1" <<'\''DISPOSABL_TRAINED_RUNTIME_READER'\''\n'
    cat "$script_dir/runtime-parts.py"
    printf '\nDISPOSABL_TRAINED_RUNTIME_READER\n}\n'
    tail -n +2 "$script_dir/train-restore.sh"
  } > "$recipe"
  package_native_setup "$recipe" "$output"
)

if [[ ${1:-} == pack-devices-training ]]; then
  script_dir=$(cd "$(dirname "$0")" && pwd)
  output=${2:?Expected the path for the packaged device training file}
  local_work=$(mktemp -d)
  trap 'rm -rf "$local_work"' EXIT
  cat > "$local_work/check.sh" <<'CHECK'
set -eu
root=/opt/disposabl-devices
test -f "$root/ephemeral-device-state"
test ! -e "$HOME/.local/share/exact-boat"
grep -Fxq 'ios-model=iPhone 17' "$root/versions.txt"
grep -Fxq 'android-profile=pixel_10_pro' "$root/versions.txt"
CHECK
  {
    (cd "$script_dir" && bun -e 'import { deviceInstallScript } from "./devices.ts"; process.stdout.write(deviceInstallScript)')
    printf '%s\n' '"$HOME/.local/bin/disposabl-device" start-bg'
  } > "$local_work/start.sh"
  package_training_setup "$local_work/check.sh" "$local_work/start.sh" "$output"
  exit
fi

train_restore_order() {
  local source=$1 deadline status
  package_training_setup "$local_work/check-create.sh" "$local_work/start.sh" "$local_work/train-native.sh"
  echo "Training restore order for $source from recipe $(git rev-parse HEAD)"
  boat new --type large --environment "$build_environment" --ttl 1800 --name disposabl-devices-restore-training \
    --from "$source" --setup-file "$local_work/train-native.sh" --json | tee "$local_work/training.jsonl"
  trained_box=$(ready_id "$local_work/training.jsonl")
  deadline=$((SECONDS + 900))
  while ((SECONDS < deadline)); do
    status=$(boat info "$trained_box" --json)
    if jq -e '.sandbox.setupStatus == "failed"' <<<"$status" >/dev/null; then
      jq -r '.sandbox.setupError' <<<"$status" >&2
      return 1
    fi
    if jq -e '.sandbox | .setupStatus == "done" and .hydrated == true' <<<"$status" >/dev/null; then
      boat exec --stream "$trained_box" -- jq -e --rawfile training /tmp/disposabl-restore-training.paths '
        (.order | map(.p)) as $recorded
        | ($training | split("\n") | map(select(length > 0))) as $expected
        | ($recorded | map(select(startswith("__system__/opt/disposabl-devices/runtime-parts/part-")))) as $runtime
        | select(($expected | length > 0)
          and all($expected[]; . as $path | $recorded | index($path) != null))
        | if any($expected[]; contains("/runtime-parts/part-")) and ($runtime - $expected | length) == 0
          then error("restore playbook has no additional iPhone boot parts")
          else {iosRuntimeParts: ($runtime | length), additionalBootParts: ($runtime - $expected | length)} end
      ' /home/user/.ascii/playbook.json
      wait_stopped "$trained_box" "$builder_stop_budget"
      snapshot_metadata "$trained_box" | jq -e '.holdsCreatorLogins == false' >/dev/null
      echo "Restore training recorded for $source"
      return 0
    fi
    sleep 3
  done
  echo "Restore training did not finish for $source" >&2
  return 1
}

local_work=$(mktemp -d)
builder=
test_box=
trained_box=
candidate=
launch_client=
cleanup() {
  local sandbox
  if [[ -n "$launch_client" ]]; then
    if jobs -pr | grep -Fxq -- "$launch_client"; then kill "$launch_client" 2>/dev/null || true; fi
    wait "$launch_client" 2>/dev/null || true
  fi
  test_box=${test_box:-$(jq -Rrs 'split("\n") | map(fromjson? | select(.event == "created")) | first.id // empty' "${launch_log:-$local_work/Create-sandbox.jsonl}" 2>/dev/null || true)}
  builder=${builder:-$(jq -rs 'map(select(.event == "created")) | first.id // empty' "$local_work/builder.jsonl" 2>/dev/null || true)}
  trained_box=${trained_box:-$(jq -rs 'map(select(.event == "created")) | first.id // empty' "$local_work/training.jsonl" 2>/dev/null || true)}
  for sandbox in "$test_box" "$builder" "$trained_box"; do
    if [[ -n "$sandbox" ]]; then boat stop "$sandbox" >&2 || true; fi
  done
  if [[ -n "$candidate" ]]; then boat snapshot rm "$candidate" >&2 || true; fi
  rm -rf -- "$local_work"
}
trap cleanup EXIT

script_dir=$(cd "$(dirname "$0")" && pwd)
cd "$script_dir"
require_committed_recipe() {
  if ! git diff --quiet HEAD -- "$script_dir" || [[ -n $(git ls-files --others --exclude-standard "$script_dir") ]]; then
    echo "Commit the Boat recipe and fixtures before building a snapshot." >&2
    return 1
  fi
}
build_environment=disposabl-snapshot-build
{
  bun -e 'import { deviceInstallScript } from "./devices.ts"; process.stdout.write(deviceInstallScript)'
  printf '%s\n' '"$HOME/.local/bin/disposabl-device" start-bg'
} > "$local_work/start.sh"
bun -e 'import { deviceImageCheck } from "./devices.ts"; process.stdout.write(deviceImageCheck(true))' > "$local_work/check-create.sh"
bun -e 'import { deviceImageCheck } from "./devices.ts"; process.stdout.write(deviceImageCheck(false))' > "$local_work/check-resume.sh"
bun -e 'import { bootstrapR2Kit, defaultR2BaseUrl } from "./exact.ts"; process.stdout.write(bootstrapR2Kit(defaultR2BaseUrl))' > "$local_work/bootstrap-exact.sh"
snapshot_name=$(bun -e 'import { DEFAULT_DEVICE_SNAPSHOT } from "./devices.ts"; console.log(DEFAULT_DEVICE_SNAPSHOT)')
candidate_prefix=disposabl-devices-candidate-
case "${1:-build}" in
  build|bake)
    runtime_environment=${BOAT_AGENT_ENVIRONMENT:-disposabl-exact-production}
    fixtures=${BOAT_MOBILE_FIXTURES:-}
    if [[ ${1:-build} == build ]]; then
      if [[ "$fixtures" != /* || ! -s "$fixtures/paperstack.apk" || ! -s "$fixtures/Paperstack.app.tar.gz" ||
        ! -s "$fixtures/star-catch.apk" || ! -s "$fixtures/StarCatch.app.tar.gz" ]]; then
        echo "BOAT_MOBILE_FIXTURES must point to the Android and iPhone Paperstack and Star Catch fixtures before publication." >&2
        exit 1
      fi
    fi
    require_committed_recipe
    recipe_commit=$(git rev-parse HEAD)
    r2_base=$(bun -e 'import { defaultR2BaseUrl } from "./exact.ts"; console.log(defaultR2BaseUrl)')
    common_pointer=$(curl -fsSL --retry 3 --max-time 10 "$r2_base/current/common.json")
    exact_ref=$(jq -er '.ref | select(test("^[a-f0-9]{40}$"))' <<<"$common_pointer")
    exact_prefix=$(jq -er '.prefix | select(test("^versions/common/[a-zA-Z0-9_-]+$"))' <<<"$common_pointer")
    if [[ -n ${EXACT_REF:-} && "$exact_ref" != "$EXACT_REF" ]]; then
      echo "Exact $EXACT_REF has no published R2 kit (current kit is $exact_ref)" >&2
      exit 1
    fi
    if [[ -n ${EXACT_KIT_PREFIX:-} && "$exact_prefix" != "$EXACT_KIT_PREFIX" ]]; then
      echo "Published Exact kit changed before Boat setup" >&2
      exit 1
    fi
    recipe_sha=$(shasum -a 256 "$script_dir/setup.sh" | awk '{print $1}')
    {
      printf '#!/usr/bin/env bash\n'
      printf 'DISPOSABL_RECIPE_COMMIT=%q\nDISPOSABL_RECIPE_SHA256=%q\n' "$recipe_commit" "$recipe_sha"
      printf 'DISPOSABL_EXACT_REF=%q\nDISPOSABL_EXACT_PREFIX=%q\n' "$exact_ref" "$exact_prefix"
      printf 'prepare_exact() {\n(\n'
      bun -e 'import { bootstrapR2Kit, defaultR2BaseUrl } from "./exact.ts"; process.stdout.write(bootstrapR2Kit(defaultR2BaseUrl, process.argv[1]))' "$exact_prefix"
      printf ')\n}\n'
      printf "install_runtime_reader() {\n  cat > \"\$1\" <<'DISPOSABL_RUNTIME_READER'\n"
      cat "$script_dir/runtime-parts.py"
      printf '\nDISPOSABL_RUNTIME_READER\n}\n'
      printf 'if [[ $# == 0 ]]; then set -- prepare; fi\n'
      tail -n +2 "$script_dir/setup.sh"
    } > "$local_work/prepare.sh"
    package_native_setup "$local_work/prepare.sh" "$local_work/prepare-native.sh"
    echo "Building Boat snapshot from $recipe_commit (setup SHA-256 $recipe_sha) with Exact $exact_ref"
    boat env info "$build_environment" --json >"$local_work/build-env.json" 2>"$local_work/build-env.err" || true
    if jq -e --arg name "$build_environment" '.error | strings | startswith("no environment named " + ($name | @json))' \
      "$local_work/build-env.json" >/dev/null; then
      if ! boat env new "$build_environment" --safe-for-third-parties true --json >"$local_work/build-env-new.json"; then
        echo "Boat could not create the credential-free environment $build_environment." >&2
        jq -r '.error // empty' "$local_work/build-env-new.json" >&2 || true
        exit 1
      fi
      boat env info "$build_environment" --json >"$local_work/build-env.json"
    fi
    jq -e '.environment | .safeForThirdParties and
      (.variables == 0 and (.secretFiles | length == 0) and (.selectedRepositories | length == 0)) and
      .proxyAiCredentials == false and
      (.effective | .passAgentsCredentials == false and .passGithub == false and .passSecrets == false and
       .passSandboxCredentials == false)' "$local_work/build-env.json" >/dev/null || {
      echo "Boat environment $build_environment could not be verified as credential-free." >&2
      jq -r '.error // empty' "$local_work/build-env.json" >&2 || true
      exit 1
    }
    boat new --type large --environment "$build_environment" --ttl 10800 --name disposabl-devices-builder \
      --setup-file "$local_work/prepare-native.sh" --json | tee "$local_work/builder.jsonl"
    builder=$(ready_id "$local_work/builder.jsonl")
    snapshot_metadata "$builder" | jq -e '.holdsCreatorLogins == false' >/dev/null
    wait_setup "$builder"
    wait_stopped "$builder" "$builder_stop_budget"
    snapshot_metadata "$builder" | jq -e '.holdsCreatorLogins == false' >/dev/null
    candidate="$candidate_prefix${builder#bx_}"
    boat snapshot "$builder" "$candidate"
    if [[ ${1:-build} == bake ]]; then
      echo "Private benchmark snapshot: $candidate"
      candidate=
      exit 0
    fi
    train_restore_order "$candidate"
    boat snapshot "$trained_box" "$candidate"
    for pass in 1 2; do
      echo "Snapshot qualification pair $pass of 2"
      EXACT_REF="$exact_ref" bash "$script_dir/setup.sh" verify "$candidate" "$runtime_environment" "$fixtures"
    done
    common_pointer=$(curl -fsSL --retry 3 --max-time 10 "$r2_base/current/common.json")
    jq -e --arg ref "$exact_ref" --arg prefix "$exact_prefix" '.ref == $ref and .prefix == $prefix' <<<"$common_pointer" >/dev/null || {
      echo "Published Exact kit changed during Boat qualification" >&2
      exit 1
    }
    require_private_snapshot_name "$snapshot_name"
    boat snapshot "$trained_box" "$snapshot_name"
    echo "Published private Boat snapshot $snapshot_name"
    ;;
  verify)
    qualify "${2:-$snapshot_name}" "${3:-}" "${4:-}"
    ;;
  verify-devices)
    source=${2:-disposabl-dev-environment-devices}
    fixtures=${3:-}
    ios_model='iPhone 17'
    startup_budget=${BOAT_DEVICE_STARTUP_BUDGET:-150}
    printf '%s\n' '#!/usr/bin/env bash' 'exec "$HOME/.local/bin/disposabl-device" start-bg' > "$local_work/start.sh"
    started=$SECONDS
    if [[ "$source" == bx_* ]]; then
      wait_for_device_shell Fresh "$started" boat fork --wait --type large --no-env --no-snapshots --ttl 1800 --json "$source"
    else
      wait_for_device_shell Fresh "$started" boat new --type large --no-env --no-snapshots --ttl 1800 \
        --name disposabl-ephemeral-device-qualification --from "$source" --setup-file "$local_work/start.sh" --json
    fi
    launch_qualification_devices Fresh "$started" "$local_work/check-create.sh"
    mobile_probe=
    if [[ -n "$fixtures" ]]; then
      verify_mobile_fixtures "$test_box" Fresh "$fixtures" "$started" &
      mobile_probe=$!
    fi
    status=0
    measure_devices "$test_box" "$started" Fresh || status=$?
    if [[ -n "$mobile_probe" ]]; then wait "$mobile_probe" || status=1; fi
    exit "$status"
    ;;
  verify-resume)
    stopped_box=${2:?Specify a stopped Boat qualification sandbox}
    runtime_environment=${3:-}
    retention_wait=$(boat info "$stopped_box" --json | jq -er --arg environment "$runtime_environment" '
      .sandbox | select(.name == "disposabl-devices-qualification" and .access == "owner" and
        .state == "stopped" and .stop.status == "completed" and .snapshotAvailable == true and
        ($environment == "" or .environment == $environment)) | .stop.endedAt |
      sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 | (605 + . - now | ceil) | [., 0] | max
    ')
    test_box=$stopped_box
    qualify_released_resume "$runtime_environment" "${4:-}" "$retention_wait"
    verify_agent_credential "$runtime_environment"
    ;;
  bake-device-state|bake-toolchain)
    source=${2:-}
    [[ $# == 2 && "$source" == "$candidate_prefix"* ]] || {
      echo "Usage: bash setup.sh $1 ${candidate_prefix}<id>" >&2
      exit 2
    }
    require_committed_recipe
    recipe_commit=$(git rev-parse HEAD)
    recipe_sha=$(shasum -a 256 "$script_dir/setup.sh" | awk '{print $1}')
    {
      printf '#!/usr/bin/env bash\n'
      printf 'DISPOSABL_RECIPE_COMMIT=%q\nDISPOSABL_RECIPE_SHA256=%q\n' "$recipe_commit" "$recipe_sha"
      printf "install_runtime_reader() {\n  cat > \"\$1\" <<'DISPOSABL_RUNTIME_READER'\n"
      cat "$script_dir/runtime-parts.py"
      printf '\nDISPOSABL_RUNTIME_READER\n}\n'
      printf 'exec >/tmp/disposabl-setup.log 2>&1\nset -- %q\n' "pack-${1#bake-}"
      tail -n +2 "$script_dir/setup.sh"
    } > "$local_work/pack-state.sh"
    package_native_setup "$local_work/pack-state.sh" "$local_work/pack-state-native.sh"
    echo "Running $1 for $source with recipe $(git rev-parse HEAD)"
    boat new --type large --environment "$build_environment" --ttl 1800 --name disposabl-device-state-builder \
      --from "$source" --setup-file "$local_work/pack-state-native.sh" --json | tee "$local_work/builder.jsonl"
    builder=$(ready_id "$local_work/builder.jsonl")
    snapshot_metadata "$builder" | jq -e '.holdsCreatorLogins == false' >/dev/null
    deadline=$((SECONDS + 600))
    while ((SECONDS < deadline)); do
      metadata=$(snapshot_metadata "$builder")
      if jq -e '.hydrated and (.state == "idle" or .state == "running" or .state == "ready")' <<<"$metadata" >/dev/null; then
        break
      fi
      sleep 2
    done
    jq -e '.hydrated and .holdsCreatorLogins == false and
      (.state == "idle" or .state == "running" or .state == "ready")' <<<"$metadata" >/dev/null
    boat exec "$builder" -- touch /tmp/disposabl-system-files-restored >/dev/null
    wait_setup "$builder"
    wait_stopped "$builder" "$builder_stop_budget"
    snapshot_metadata "$builder" | jq -e '.holdsCreatorLogins == false' >/dev/null
    candidate="$candidate_prefix${builder#bx_}"
    boat snapshot "$builder" "$candidate"
    echo "Private benchmark snapshot: $candidate"
    candidate=
    ;;
  train)
    source=${2:-}
    [[ $# == 2 && "$source" == "$candidate_prefix"* ]] || {
      echo "Usage: bash setup.sh train ${candidate_prefix}<id>" >&2
      exit 2
    }
    require_committed_recipe
    train_restore_order "$source"
    trained_name="$candidate_prefix${trained_box#bx_}"
    boat snapshot "$trained_box" "$trained_name"
    echo "Private trained snapshot: $trained_name"
    ;;
  *)
    echo "Usage: bash setup.sh [build | bake | bake-device-state candidate | bake-toolchain candidate | verify [snapshot [environment [fixture-directory]]] | verify-devices [snapshot [fixture-directory]] | verify-resume sandbox [environment [fixture-directory]] | train candidate]" >&2
    exit 2
    ;;
esac
