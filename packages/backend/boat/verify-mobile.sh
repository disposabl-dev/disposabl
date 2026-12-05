#!/usr/bin/env bash
# Run the Paperstack editor and Exact Tennis fixtures inside a qualification sandbox.
set -euo pipefail

platform=${1:?Specify android or ios}
fixtures=${2:?Specify the fixture directory}
evidence=${3:?Specify the evidence directory}
game=${4:-tennis}
phase=${5:-Create}
startup_budget=${6:-150}
device="$HOME/.local/bin/disposabl-device"
mkdir -p "$evidence"

android() { "$device" android adb "$@"; }
ios() { "$device" iphone-duo sim "$@"; }

assert_clean_device() {
  local apps game_bundle=com.exact.tennis
  if [[ "$game" == star-catch ]]; then game_bundle=dev.boat.starcatch; fi
  if [[ "$game" == workspace-repack ]]; then game_bundle=dev.boat.exact.smoke; fi
  if [[ "$platform" == android ]]; then
    apps=$(android shell cmd package list packages | tr -d '\r' | sed 's/^package://')
    grep -Fxq android <<< "$apps" || return 1
  else
    apps=$(ios apps --all | cut -f1)
    grep -Fxq com.apple.Preferences <<< "$apps" || return 1
  fi
  if grep -Fxq -e dev.disposabl.fresh.paperstack -e "$game_bundle" <<< "$apps"; then
    echo "$platform started with previously installed test apps" >&2
    return 1
  fi
  echo "$platform started without the previous session's installed test apps"
}

capture() {
  if [[ "$platform" == android ]]; then
    android exec-out screencap -p > "$1"
  else
    ios screenshot -o "$1" >/dev/null
  fi
}

verify_tennis_court() {
  local frame="$evidence/$platform-tennis.png" deadline=$((SECONDS + 25))
  until ((SECONDS >= deadline)); do
    capture "$frame"
    if python3 - "$frame" <<'PY'
import sys
from PIL import Image

with Image.open(sys.argv[1]) as image:
    width, height = image.size
    court = image.crop((width // 4, height * 2 // 5, width * 3 // 4, height * 3 // 5))
    colors = list(court.convert('RGB').resize((40, 40)).getdata())
    blue_pixels = sum(blue >= 85 and blue - red >= 30 and green - red >= 15 for red, green, blue in colors)
    sys.exit(0 if blue_pixels >= len(colors) // 8 else 1)
PY
    then
      return 0
    fi
    sleep 1
  done
  echo "$platform Tennis did not render the court" >&2
  return 1
}

star_position() {
  local frame=$1 comparison=${2:-any} reference=${3:-} deadline=$((SECONDS + 25)) position
  until ((SECONDS >= deadline)); do
    capture "$frame"
    if position=$(python3 - "$frame" "$comparison" "$reference" <<'PY'
import sys
from PIL import Image

with Image.open(sys.argv[1]) as image:
    image = image.convert('RGB')
    image.thumbnail((240, 240))
    pixels = [
        (i % image.width, i // image.width)
        for i, (red, green, blue) in enumerate(image.getdata())
        if image.height * 0.30 <= i // image.width <= image.height * 0.61
        and red >= 246 and 205 <= green <= 223 and 98 <= blue <= 116
    ]
    if len(pixels) < 10:
        sys.exit(1)
    x, y = (sum(axis) / len(pixels) for axis in zip(*pixels))
    position = (round(100 * x / image.width), round(100 * y / image.height))
    if sys.argv[2] != 'any':
        reference = tuple(map(int, sys.argv[3].split()))
        distance = sum(abs(axis - original) for axis, original in zip(position, reference))
        if (sys.argv[2] == 'moved' and distance < 4) or (sys.argv[2] == 'reset' and distance > 2):
            sys.exit(1)
    print(*position)
PY
    ); then
      printf '%s\n' "$position"
      return 0
    fi
    sleep 1
  done
  echo "$platform Star Catch did not render the requested star state ($comparison)" >&2
  return 1
}

verify_star_catch() {
  local before after reset
  if [[ "$platform" == android ]]; then
    android install -r "$fixtures/star-catch.apk"
    android_open dev.boat.starcatch
    android_find 'Stars collected: 0' >/dev/null
    before=$(star_position "$evidence/$platform-star-catch-start.png")
    android_tap 'CATCH A STAR'
    android_find 'Stars collected: 1' >/dev/null
    after=$(star_position "$evidence/$platform-star-catch-moved.png" moved "$before")
    android_tap 'Start over'
    android_find 'Stars collected: 0' >/dev/null
  else
    ios install "$fixtures/StarCatch.app.tar.gz"
    ios terminate dev.boat.starcatch >/dev/null 2>&1 || true
    ios launch dev.boat.starcatch
    ios wait 'Stars collected: 0' --timeout 35
    before=$(star_position "$evidence/$platform-star-catch-start.png")
    ios tap 'CATCH A STAR'
    ios wait 'Stars collected: 1' --timeout 20
    after=$(star_position "$evidence/$platform-star-catch-moved.png" moved "$before")
    ios tap 'Start over'
    ios wait 'Stars collected: 0' --timeout 20
  fi
  reset=$(star_position "$evidence/$platform-star-catch-reset.png" reset "$before")
  echo "$platform Star Catch visible positions: $before, $after, $reset"
  echo "BOAT_SMOKE_$(tr '[:lower:]' '[:upper:]' <<< "$platform")_STAR_CATCH"
}

android_open() {
  local bundle=$1 activity
  activity=$(android shell cmd package resolve-activity --brief \
    -a android.intent.action.MAIN -c android.intent.category.LAUNCHER "$bundle" | tail -1 | tr -d '\r')
  [[ "$activity" == "$bundle/"* ]]
  android shell am force-stop "$bundle"
  android shell am start -W -n "$activity"
}

android_find() {
  local label=$1 deadline=$((SECONDS + 35)) point
  local dump=/sdcard/disposabl-qualification.xml
  until ((SECONDS >= deadline)); do
    android shell rm -f "$dump"
    if android shell uiautomator dump "$dump" >/dev/null 2>&1 &&
      android exec-out cat "$dump" > "$evidence/android-ui.xml" &&
      point=$(python3 - "$evidence/android-ui.xml" "$label" <<'PY'
import re
import sys
from xml.etree import ElementTree

document, label = sys.argv[1:]
for node in ElementTree.parse(document).iter("node"):
    if label not in (node.get("text"), node.get("content-desc")):
        continue
    coordinates = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.get("bounds", ""))
    if coordinates:
        left, top, right, bottom = map(int, coordinates.groups())
        if left < right and top < bottom:
            print((left + right) // 2, (top + bottom) // 2)
            sys.exit(0)
sys.exit(1)
PY
      ); then
      printf '%s\n' "$point"
      return 0
    fi
    sleep 1
  done
  echo "Android did not display $label" >&2
  return 1
}

android_tap() {
  local point x y
  point=$(android_find "$1")
  read -r x y <<< "$point"
  android shell input tap "$x" "$y"
}

case "$platform" in
  android) ready=(android status) ;;
  ios) ready=(iphone-duo ready) ;;
  *) echo "Unknown mobile platform: $platform" >&2; exit 2 ;;
esac
deadline=$((SECONDS + startup_budget))
until timeout 8 "$device" "${ready[@]}" >/dev/null 2>&1; do
  if ((SECONDS >= deadline)); then
    echo "$platform did not become ready for the app and game checks" >&2
    exit 1
  fi
  sleep 1
done
if [[ ( "$phase" == Fresh || "$phase" == Resume ) && -f /opt/disposabl-devices/ephemeral-device-state ]]; then
  assert_clean_device
fi

if [[ "$game" == workspace-repack ]]; then
  bundle=dev.boat.exact.smoke
  if [[ "$platform" == android ]]; then
    android install "$fixtures/app.apk"
    android_open "$bundle"
    android_find 'Hello from BoatSmoke.' >/dev/null
    android_tap Like
    android_find Unlike >/dev/null
  else
    ios install "$fixtures/app.ipa"
    ios launch "$bundle"
    ios wait 'Hello from BoatSmoke.' --timeout 35
    ios tap Like
    ios wait Unlike --timeout 20
  fi
  capture "$evidence/$platform-workspace-build.png"
  echo "BOAT_SMOKE_$(tr '[:lower:]' '[:upper:]' <<< "$platform")_WORKSPACE_REPACK"
  exit
fi

case "$platform" in
  android)
    android install -r "$fixtures/paperstack.apk"
    android_open dev.disposabl.fresh.paperstack
    android_tap 'Preview draft'
    android_find 'Edit draft' >/dev/null
    android exec-out screencap -p > "$evidence/android-paperstack.png"
    echo 'BOAT_SMOKE_ANDROID_PAPERSTACK'

    if [[ "$game" == star-catch ]]; then verify_star_catch; exit; fi
    android install -r "$fixtures/tennis.apk"
    android_open com.exact.tennis
    android_tap 'Play offline'
    android_find 'Offline opponent' >/dev/null
    verify_tennis_court
    android_tap 'Pause'
    android_find 'Paused' >/dev/null
    android exec-out screencap -p > "$evidence/android-tennis-paused.png"
    echo 'BOAT_SMOKE_ANDROID_TENNIS'
    ;;
  ios)
    ios install "$fixtures/Paperstack.app.tar.gz"
    ios terminate dev.disposabl.fresh.paperstack >/dev/null 2>&1 || true
    ios launch dev.disposabl.fresh.paperstack
    ios wait 'Preview draft' --timeout 35
    ios tap 'Preview draft'
    ios wait 'Edit draft' --timeout 20
    ios screenshot -o "$evidence/ios-paperstack.png"
    echo 'BOAT_SMOKE_IOS_PAPERSTACK'

    if [[ "$game" == star-catch ]]; then verify_star_catch; exit; fi
    ios install "$fixtures/Tennis.app.tar.gz"
    ios terminate com.exact.tennis >/dev/null 2>&1 || true
    ios launch com.exact.tennis
    ios wait 'Play offline' --timeout 35
    ios tap 'Play offline'
    ios wait 'Offline opponent' --timeout 30
    verify_tennis_court
    ios tap 'Pause'
    ios wait 'Paused' --timeout 20
    ios screenshot -o "$evidence/ios-tennis-paused.png"
    echo 'BOAT_SMOKE_IOS_TENNIS'
    ;;
  *) echo "Unknown mobile platform: $platform" >&2; exit 2 ;;
esac
