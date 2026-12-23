---
name: peach-local-canvas
description: Use the 10-device 100% local Peach Canvas (4 iOS + 4 Android + 2 foldable iPhone Duos) to test, interact with, and visually verify One apps locally or inside Boat sandboxes.
---

# 10-Device Local Peach Canvas

Runs **4 iOS + 4 Android + 2 foldable iPhone Duo** simulators simultaneously inside one shared headless Chromium browser (`http://127.0.0.1:7670`), completely locally with zero `peachsim.com` dependency.

## Device slots

- **iOS (4)**: `ios-17-pro` (iPhone 17 Pro), `ios-16` (iPhone 16), `ios-se` (iPhone SE), `ios-ipad-11` (iPad Pro 11")
- **Android (4)**: `and-pixel-10` (Pixel 10), `and-pixel-8-3btn` (Pixel 8 3-button nav), `and-s24` (Galaxy S24), `and-s24-ultra` (Galaxy S24 Ultra)
- **Foldable iPhone Duos (2)**: `ios-duo-closed` (466×678 cover), `ios-duo-book` (951×669 unfolded Book/split)

## Starting locally vs in Boat vs local-to-Boat bridge

- **Cloud sandboxes (`disposabl-environment` — Boat or Cubicle)**: already running automatically on create/resume (`http://127.0.0.1:7670`) with blank OS Home Screens. Use `peach-canvas` directly.
- **Local dev + Boat cloud devices (no local Xcode/Android/Peach needed)**: run `disposabl devices --port 3100` in your project to reverse-tunnel your local `one dev` server into your 10-device Boat Canvas and open the live Canvas UI in your browser. Local agents can then run `disposabl devices status|load|errors|describe|do|posture|capture --dir /tmp/qa` (downloading all 10 PNGs locally).
- **Local MacBook (direct local Peach)**: run `bun scripts/peach-canvas.ts` (blank simulators) or `bun scripts/peach-canvas.ts 3100` (auto-loads port 3100 if listening).

## Multi-app & visual QA workflow

1. Start your One dev server (e.g., `cd apps/app && one dev --port 3100`).
2. Check running devices:
   ```sh
   peach-canvas status
   ```
3. Load an app onto all 10 devices (or specific subsets when working on multiple apps on different ports):
   ```sh
   peach-canvas load 3100 --app-name "MyApp"
   # Side-by-side second app on another port:
   peach-canvas load 3101 --slots ios-17-pro,and-pixel-10 --app-name "SecondApp"
   # Eject back to blank Home Screens:
   peach-canvas clear
   ```
4. Check runtime errors across every simulator:
   ```sh
   peach-canvas errors
   ```
5. Inspect UI trees, fold/unfold Duos, and drive interactions (any `standby` slot on 8 GB VMs wakes automatically on demand):
   ```sh
   peach-canvas describe ios-17-pro
   peach-canvas do ios-17-pro tap-text "New Game"
   peach-canvas do and-pixel-10 tap 180 420
   peach-canvas posture ios-duo-closed open
   ```
6. Capture PNG screenshots across all 10 devices and visually inspect them to catch layout, safe-area, 3-button Android nav, iPhone SE overflow, iPad scaling, and Duo hinge issues:
   ```sh
   peach-canvas capture --dir /tmp/peach-qa
   # Force fresh re-render across standby slots too:
   peach-canvas capture --dir /tmp/peach-qa --fresh
   ```
