#!/usr/bin/env bash
# Run the Paperstack editor and Exact Tennis fixtures inside a qualification sandbox.
set -euo pipefail

platform=${1:?Specify android or ios}
fixtures=${2:?Specify the fixture directory}
evidence=${3:?Specify the evidence directory}
device="$HOME/.local/bin/disposabl-device"
mkdir -p "$evidence"

android() { "$device" android adb "$@"; }
ios() { "$device" iphone-duo sim "$@"; }

verify_tennis_court() {
  local frame="$evidence/$platform-tennis.png" deadline=$((SECONDS + 25))
  until ((SECONDS >= deadline)); do
    if [[ "$platform" == android ]]; then
      android exec-out screencap -p > "$frame"
    else
      ios screenshot -o "$frame"
    fi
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
  android)
    android install -r "$fixtures/paperstack.apk"
    android_open dev.disposabl.fresh.paperstack
    android_tap 'Preview draft'
    android_find 'Edit draft' >/dev/null
    android exec-out screencap -p > "$evidence/android-paperstack.png"
    echo 'BOAT_SMOKE_ANDROID_PAPERSTACK'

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
