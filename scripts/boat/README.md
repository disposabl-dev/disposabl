# Boat Dual Android 17 Emulator Setup

Fast-booting setup for running **2 headless Android 17 emulators** (`emulator-5554` and `emulator-5556`) on a Boat **`large`** sandbox (**8 vCPU, 16 GB RAM, 111 GB disk, Ubuntu 24.04 LTS, `/dev/kvm`**).

## How it works

1. **Shell returns immediately (`ready` in ~4–10s):**
   - `boat new` and `boat resume` never block on emulator boot.
   - Emulators run under `systemd` (`enable-ksm.service`, `adb-server.service`, `android-emulator@1.service`, `android-emulator@2.service`) in the background, so `boat exec` / SSH / bash commands execute immediately while emulators warm up.
2. **Shared-resource architecture (`EMU_BOOT_MODE=warm-userdata` + `EMU_SHARED_AVD=1` + KSM):**
   - Uses **Android 17.0 (4 KB page size)** (`system-images;android-37.0;google_apis;x86_64`) + `cmdline-tools` `17093898` + `platforms;android-37.0` + `build-tools;37.0.0` + `ndk;27.1.12297006` + OpenJDK 21 JDK + OneStack (`one`) + `@disposabl/cli` in `/opt/android-sdk` (hydrated eagerly by Boat alongside system files). Using the 4 KB `google_apis` image ensures native libraries built with 4 KB ELF alignment (such as OneStack's `libbun.so`) run cleanly without SIGSEGV on 16 KB page-size images (`google_apis_ps16k`).
   - **Why `-no-snapshot` warm-userdata beats Quick Boot `ram.bin` on Boat:** Quick Boot saves an uncompressed `~2.4 GB` `ram.bin` per AVD (`4.8 GB` for 2 emulators), which took 46–108s to hydrate over Boat snapshot storage. Pre-warming `userdata` once (dexopt, animations off, stay-awake, keyguard dismissed, ADB auth keys) and booting with `-no-snapshot` avoids that `4.8 GB` transfer.
   - **Single shared `-read-only` AVD (`EMU_SHARED_AVD=1`, default):** Both `emulator-5554` and `emulator-5556` boot from one pre-warmed `~1.0 GB` AVD (`emu1`) using `-read-only -no-snapshot`. QEMU gives each instance an isolated ephemeral Copy-on-Write `/data` overlay in `/tmp`, halving AVD snapshot storage, eliminating dirty `qcow2` writes on `boat stop`, and keeping both instances isolated. Set `EMU_SHARED_AVD=0` if you want separate writable AVDs whose installed APKs persist across >10-min cold-resumes.
   - **Linux KSM (`enable-ksm.service`):** Enables `/sys/kernel/mm/ksm/run=1` on every boot/resume to deduplicate identical Android 17 kernel/ART/framework memory pages across both KVM instances.
3. **Cold-resume (>10 min) & warm-resume (<10 min) safety:**
   - Enabled `systemd` units under `/etc/systemd/system/` are persisted in Boat snapshots and automatically start both emulators in parallel on every cold-resume (>10 min) and every `--from` deploy.
   - `~/.boat/pre-stop` runs `adb shell sync` + `sync` without killing running emulators, so **warm resumes (<10 min)** keep both emulators live in RAM (**0s**) while **cold resumes (>10 min)** have clean flushed disks.

## Measured benchmarks (Boat `large`, 8 vCPU / 16 GB RAM, Android 17.2 / API 37.2)

- Template build (`scripts/boat/android-sandbox.sh build-template android-dual-emu`): **`198–248s` (~3.5–4 min)** one-time.
- Shared single-AVD (`EMU_SHARED_AVD=1`) + KSM uncontended cold-start: **`3.79s` shell ready / `38.79s` both emulators ready (`+35.00s` after ready)**, `1.0 GB` total AVD footprint.

### 3× Parallel Cold-Start (`boat new --type large --from android-dual-emu`)

| Run | Shell ready | Independent bash | Both emulators ready (total) | Both emulators ready (after shell ready) |
| --- | ---: | ---: | ---: | ---: |
| Run 1 | `5.74s` | `6.60s` (`+0.86s`) | `71.27s` | `+65.53s` |
| Run 2 | `4.97s` | `5.83s` (`+0.86s`) | `60.95s` | `+55.98s` |
| Run 3 | `4.86s` | `7.91s` (`+3.05s`) | `62.20s` | `+57.34s` |
| **3-Run Average** | **`5.19s`** | **`6.78s` (`+1.59s`)** | **`64.81s`** | **`+59.62s`** |

### 3× Parallel Cold-Resume (`boat resume`, after >11 min stopped, new VMs)

| Run | Shell ready | Independent bash | Both emulators ready (total) | Both emulators ready (after shell ready) |
| --- | ---: | ---: | ---: | ---: |
| Run 1 | `4.36s` | `5.48s` (`+1.12s`) | `103.03s` | `+98.67s` |
| Run 2 | `10.42s` | `12.11s` (`+1.69s`) | `57.51s` | `+47.09s` |
| Run 3 | `16.14s` | `17.07s` (`+0.93s`) | `67.38s` | `+51.24s` |
| **3-Run Average** | **`10.31s`** | **`11.55s` (`+1.25s`)** | **`75.97s`** | **`+65.67s`** |

*(All emulator boots verified `ANDROID=17`, `SDK=37.2`, `sys.boot_completed=1`, `pm path android`, and live `adb exec-out screencap -p`.)*

## Files

- `scripts/boat/setup-android-emulators.sh` — Boat `--setup-file` script (<64 KB UTF-8). Installs OpenJDK 21 JDK, Android SDK + NDK + Android 17.0 (4 KB) system image, OneStack (`one`), `@disposabl/cli`, pre-warms AVD(s), and enables the systemd services.
- `scripts/boat/android-sandbox.sh` — Host CLI wrapper to build a reusable Boat saved snapshot (`build-template`) and create/resume/inspect named `large` sandboxes.

## Usage

### Option A: Fastest cold starts + cold resumes (recommended)

1. **Build the reusable Boat saved snapshot once** (~3.5–4 min one-time):

   ```bash
   scripts/boat/android-sandbox.sh build-template android-dual-emu
   ```

2. **Create any named 8 vCPU / 16 GB RAM sandbox** (shell returns in seconds; both emulators boot in background via systemd):

   ```bash
   scripts/boat/android-sandbox.sh create my-android-box
   # Or directly with boat CLI:
   boat new --name my-android-box --type large --from android-dual-emu
   ```

3. **Cold-resume after >10 min stopped** (shell returns in seconds; systemd boots both emulators in background):

   ```bash
   scripts/boat/android-sandbox.sh resume my-android-box
   ```

4. **Wait for both emulators only when a bash step actually needs `adb`:**

   ```bash
   # Inside the sandbox:
   wait-for-emulators --timeout 90
   adb devices

   # Or from your host:
   scripts/boat/android-sandbox.sh wait my-android-box 90
   ```

### Option B: Direct `--setup-file` without a saved snapshot

```bash
boat new --name my-android-box --type large --setup-file scripts/boat/setup-android-emulators.sh
```

`boat new` still returns the shell immediately while `--setup-file` runs in the background (watch `setupStatus` via `boat info <id>` or `~/android-emu-setup.log` inside the sandbox).

## Tunable environment variables

Override any default via `--env KEY=VALUE` during `build-template` or `boat new --setup-file`:

| Variable | Default | Notes |
| --- | --- | --- |
| `ANDROID_SYSTEM_IMAGE` | `system-images;android-37.0;google_apis;x86_64` | Android 17.0 4 KB page-size image (compatible with 4 KB ELF native libs like OneStack's `libbun.so`) |
| `EMU_BOOT_MODE` | `warm-userdata` | `warm-userdata` (fastest on Boat, 0 GB `ram.bin`) or `snapshot` (Quick Boot `ready` snapshot) |
| `EMU_SHARED_AVD` | `1` | `1` = single shared `~1.0 GB` `-read-only` AVD with isolated `/tmp` CoW overlays; `0` = separate writable `emu1`/`emu2` |
| `EMU_DEVICE` | `pixel_6` | AVD hardware profile |
| `EMU_GPU` | `swiftshader_indirect` | Software renderer (`swangle_indirect` also supported) |
| `EMU_RAM_MB` | `2048` | Per-emulator RAM (4 GB total for 2 emulators, 12 GB free on 16 GB `large` box) |
| `EMU_CORES` | `3` | Per-emulator vCPUs (6 vCPUs max across 2 emulators on 8 vCPU machine) |
| `EMU_PORT_1` / `EMU_PORT_2` | `5554` / `5556` | ADB serials `emulator-5554` and `emulator-5556` |
