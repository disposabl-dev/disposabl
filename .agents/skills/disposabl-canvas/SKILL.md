---
name: disposabl-canvas
description: Use the 10-device Disposabl Canvas (4 iOS + 4 Android + 2 foldable iPhone Duos) to test, interact with, and visually verify One apps locally or in cloud sandboxes.
---

# Disposabl Canvas

Runs **4 iOS + 4 Android + 2 foldable iPhone Duo** simulators simultaneously inside one shared headless Chromium browser (`http://127.0.0.1:7670`).

## Device slots

- **iOS (4)**: `ios-17-pro` (iPhone 17 Pro), `ios-16` (iPhone 16), `ios-se` (iPhone SE), `ios-ipad-11` (iPad Pro 11")
- **Android (4)**: `and-pixel-10` (Pixel 10), `and-pixel-8-3btn` (Pixel 8 3-button nav), `and-s24` (Galaxy S24), `and-s24-ultra` (Galaxy S24 Ultra)
- **Foldable iPhone Duos (2)**: `ios-duo-closed` (466×678 cover), `ios-duo-book` (951×669 unfolded Book/split)

## Usage

- **From your laptop (cloud sandbox)**: use `disposabl canvas` — starts/resumes your shared sandbox, checks billing, opens reverse tunnels for local dev servers, and maps all simulator verbs 1:1.
  - `disposabl canvas start [--open]` / `disposabl canvas status` / `disposabl canvas stop [--port 3100] [--force]`
  - `disposabl canvas load 3100 --app-name "MyApp"` / `disposabl canvas clear`
  - `disposabl canvas capture --dir /tmp/qa` / `disposabl canvas record ios-17-pro --output /tmp/demo.mp4`
- **Inside a cloud sandbox**: `disposabl-canvas` is already running on `:7670`. Run `disposabl-canvas status`, `disposabl-canvas load 3100`, `disposabl-canvas capture --dir /tmp/qa`, or any simulator verb directly.
- **Locally on macOS**: run `bun scripts/disposabl-canvas.ts` (blank simulators) or `bun scripts/disposabl-canvas.ts 3100`.

## 1:1 Simulator Passthrough

Pass any simulator verb directly (defaults to `ios-17-pro`, or prefix with a slot ID / `--slots <sel>`):

```sh
disposabl-canvas describe
disposabl-canvas and-pixel-10 do tap-text "New Game"
disposabl-canvas ios-duo-closed device posture open
disposabl-canvas --slots all get errors 5
disposabl-canvas settings --theme dark
```
