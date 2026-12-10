# Named SimBox snapshot PoC (`simbox-poc-2promax-2duo`)

A named snapshot is a committed text spec that, when forked on a fresh
machine by running one script, provides exactly the same set of simulator
devices every time: **2x iPhone 18 Pro Max + 2x iPhone Duo**.

- Spec: `snapshots/simbox-poc-2promax-2duo.json`
- Fork: `scripts/fork-simbox-snapshot.sh`
- Verify: `scripts/verify-simbox-snapshot.sh`

This repository ships text only. It contains no Apple software, no device
data, and no secrets (see [Security and license](#security-and-license)).

## Naming mapping

There is no `iPhone 19 Pro Max` simdevicetype in Xcode 27.2, and no
simbox preset by that name. Do not search Xcode or simbox for it. The
marketed "19 Pro Max" name maps to an older-model-name device type whose
model identifier is in the 19 series:

| Requested / marketed name | simbox preset | Model | Model identifier | macOS device type | Runtime build | macOS runtime id |
| --- | --- | --- | --- | --- | --- | --- |
| iPhone 19 Pro Max | `iphone-18-pro-max` | iPhone 18 Pro Max | `iPhone19,3` | `iPhone 18 Pro Max` | `24B8117` | `com.apple.CoreSimulator.SimRuntime.iOS-27-2` |
| iPhone Duo | `iphone-duo` | iPhone Duo | `iPhone19,4` | `iPhone Duo` | `24B91016s` | `com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4` |

Details that matter:

- **Pro Max**: 1320x2868 at 3x, single display, runtime build `24B8117`
  (the standard iOS 27.2 runtime, device type name `iPhone 18 Pro Max`).
- **iPhone Duo**: `dual_display`, cover display 1398x2034 at 3x (inner
  display 2007x2853 portrait — the same panel is 2853x2007 in
  landscape/unfolded orientation; the spec uses the portrait form as
  canonical), requires `V68.usdz`, and runs **only** on the
  Duo-only runtime build `24B91016s` (the "s" build, macOS runtime id
  above, device type name `iPhone Duo`). Duo devices cannot run on
  `24B8117`, and Pro Max devices cannot run on `24B91016s`. The two
  runtimes are separate downloads/installations on both platforms.

Instance names are fixed by the spec (overridable with `--prefix`):

| # | macOS display name | Linux (simbox) name | Preset / device type |
| --- | --- | --- | --- |
| 1 | `Disposabl Snapshot ProMax 1` | `iphone18max1` | `iphone-18-pro-max` |
| 2 | `Disposabl Snapshot ProMax 2` | `iphone18max2` | `iphone-18-pro-max` |
| 3 | `Disposabl Snapshot Duo 1` | `iphoneduo1` | `iphone-duo` |
| 4 | `Disposabl Snapshot Duo 2` | `iphoneduo2` | `iphone-duo` |

Linux names are simbox-safe (1-64 chars, `[A-Za-z0-9._-]`); macOS names
are display names with spaces, which `simctl create` accepts.

## Architecture

```
snapshots/simbox-poc-2promax-2duo.json   (the named snapshot: text spec)
            |
            v
scripts/fork-simbox-snapshot.sh          (reads spec via python3, no jq)
       /                      \
  Darwin                    Linux x86_64
  native simctl             simbox native + x86sim engine
       |                      |
  2x Pro Max (24B8117)     2x Pro Max (preset iphone-18-pro-max)
  2x Duo     (24B91016s)   2x Duo     (preset iphone-duo, --dual screenshots)
```

Both paths are idempotent on a host without pre-existing exact-name
duplicates: the fork script looks up each exact device name first and
skips/reuses devices that already exist, so re-running it converges on
the 4 snapshot names instead of accumulating duplicates. Two
fail-closed exceptions apply in real (non-dry-run) runs: if the device
list is empty/unparseable the fork aborts rather than guessing (creating
blind risks duplicate UDIDs), and if more than one device matches an
exact name it fails loudly listing the UDIDs/ids for manual cleanup.
`scripts/verify-simbox-snapshot.sh` lists the 4 devices with state (and
UDID on macOS), reports duplicates as such, and exits non-zero if any
device or required runtime is missing.

Verified on macOS with Xcode 27.2 on 2026-12-11 (evidence only; UDIDs
are discovered by the scripts, never hardcoded): ProMax devices
`5AC71DA7-041E-4D27-9599-B6B68D7D0CE4` and
`37AD9280-2766-4BC6-8695-C67CD85494AC`, Duo devices
`C1340DC4-3E48-4CD2-A3CA-307F0A311C0C` and
`96F0A4E3-40AF-41E7-8B2C-94C45B0FA3F1`; pristine unbooted device dirs are
17M, growing to 1.6-1.9G once booted.

## Fork on macOS (native simctl, downloads nothing)

Prerequisite: your own Xcode 27.2 with **both** runtimes already
installed. Confirm first:

```sh
xcrun simctl list runtimes
# iOS 27.2 (27.2 - 24B8117)    - com.apple.CoreSimulator.SimRuntime.iOS-27-2
# iOS 27.2 (27.2 - 24B91016s)  - com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4
```

If a runtime is missing, install it through your own Xcode (Xcode >
Settings > Components, or Apple's runtime downloads). The fork script
fails its preflight in that case and never downloads anything on macOS.

Preview, then fork:

```sh
scripts/fork-simbox-snapshot.sh --dry-run
scripts/fork-simbox-snapshot.sh
```

Under the hood, per device:

```sh
xcrun simctl create "Disposabl Snapshot ProMax 1" "iPhone 18 Pro Max" "com.apple.CoreSimulator.SimRuntime.iOS-27-2"
xcrun simctl create "Disposabl Snapshot Duo 1" "iPhone Duo" "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4"
```

Boot and screenshot (optional): `--boot` boots each device and writes
screenshots to `--out-dir` (default `snapshots/out`):

```sh
scripts/fork-simbox-snapshot.sh --boot --out-dir snapshots/out
xcrun simctl boot <udid>
xcrun simctl io <udid> screenshot <path>.png                       # Pro Max
xcrun simctl io <udid> screenshot --display=1 <path>.png           # Duo (cover)
```

Two macOS traps, both handled by the script:

1. **`simctl create` is not idempotent.** Re-running it with an existing
   name exits 0 and creates a *distinct duplicate UDID* with the same
   name. The script therefore parses `xcrun simctl list devices -j`
   with python3 and checks for the exact name before every create,
   reusing the existing UDID instead.
2. **Duo screenshots need an explicit display.** Plain
   `simctl io <udid> screenshot` on a Duo fails with exit 22 ("Cannot
   choose between 2 displays" — cover LCD 1398x2034 is display 1;
   inner LCD-1 2007x2853 is the second display and is black while
   folded). The script uses `--display=1` (cover) for Duo devices.

Boot handling in `--boot` (exactly what the script does): on macOS it
checks each device's state in the fork-start `simctl list devices -j`
snapshot and skips `simctl boot` for devices already `Booted` (booting
an already-booted device errors); otherwise it boots. It then retries
the screenshot up to 6 times, requiring a non-empty file with a valid
PNG signature. Per-device boot/screenshot failures are recorded, the
remaining devices are still attempted, and the script exits nonzero at
the end if any device failed. Honest limits: do not trust `bootstatus`
alone (a fresh Pro Max can finish bootstatus showing only the Apple
logo, and a Duo can end "Data Migration Failed" yet be Booted with a
working UI), and a valid PNG does **not** prove SpringBoard is ready —
an Apple-logo frame is a valid PNG. Inspect the screenshots manually
before treating a device as UI-ready.

## Fork on Linux (simbox / x86sim, x86_64 only)

simbox's native backend is Linux-x86_64-only, which is why macOS uses
native simctl above. On Linux:

```sh
# 1. Install simbox (Python >= 3.12) and the x86sim engine. Upstream
#    install is clone + editable (there is no plain-pip
#    release to rely on); pin the clone to a commit/tag for
#    reproducibility -- unpinned upstream is an open question below.
git clone https://github.com/anshpay/simbox.git && cd simbox && pip install -e .
simbox engine install --backend x86sim [--tag <tag>]      # pin --tag; see open questions

# 1b. Readiness checks: host/GPU transport/runtimes, then Vulkan GPUs.
simbox native status
simbox native gpus
```

Then supply your
own Xcode — exactly one source flag, and never `--no-3d-models` or
iPhone Duo breaks because `V68.usdz` is required:

```sh
# 2. Extract SimulatorHID/CoreSimulatorBridge from YOUR Xcode.
simbox native setup-xcode --xip <path-to-your-Xcode.xip>
#    (alternatives: --pkg <XcodeSystemResources.pkg>,
#                   --xcode-app <Xcode.app>,
#                   --from-vm <simbox-vm-name>)
```

```sh
# 3. Fetch both runtimes from Apple (no Apple ID; ~8.3 GB download and
#    ~26 GB unpacked per build, 38 GiB base floor (45 GiB conservative
#    if catalog size unavailable) free per fetch). NOTE: merely being
#    listed by `simbox native runtime list` (the x86sim catalog) does
#    not mean downloaded -- check downloaded==true / LOCAL yes.
simbox native runtime fetch 24B8117
simbox native runtime fetch 24B91016s
simbox native runtime list        # confirm LOCAL yes for both builds
simbox native duo-status          # check Duo readiness (24B91016s + V68.usdz) BEFORE creating Duo devices
```

```sh
# 4. Fork the snapshot (or let step 3 happen via --fetch-runtimes).
scripts/fork-simbox-snapshot.sh --dry-run
scripts/fork-simbox-snapshot.sh --fetch-runtimes   # fetches any missing runtime first
scripts/fork-simbox-snapshot.sh --boot             # optional: boot + screenshot all 4
```

Under the hood, per device:

```sh
simbox native create iphone18max1 --preset iphone-18-pro-max --gpu auto
simbox native create iphoneduo1   --preset iphone-duo    --gpu auto
simbox native boot iphone18max1
simbox native screenshot iphoneduo1 --out <path>.png --dual   # Duo: both postures
```

Linux Duo `--dual` does **not** write `<path>.png` itself: it writes
`<stem>-folded.png` and `<stem>-unfolded.png` next to it (e.g.
`--out shot.png` produces `shot-folded.png` and `shot-unfolded.png`).
The fork script's PNG validation checks both suffixed files.

Runtime fetching is opt-in (`--fetch-runtimes`) because each build is
large; it is the only download the fork script can trigger, it happens
only on Linux, and it goes from Apple to your machine via x86sim. The
script prints the exact fetch commands either way.

Optional saved-state fork (Linux, local only): `simbox turbo saved save`
on a stopped device plus restore can fork it into a new named device on
a reflink filesystem. This is a local convenience only — saved-state
images are device data and must never be distributed or committed.

## Sizes, RAM, and disk budgets

| Item | macOS (verified) | Linux (per simbox / x86sim) |
| --- | --- | --- |
| Runtime `24B8117` disk image | 8,315,434,484 B (~8.3 GB) | ~8.3 GB download, ~26 GB unpacked |
| Runtime `24B91016s` disk image | 8,338,867,041 B (~8.3 GB) | ~8.3 GB download, ~26 GB unpacked |
| Both runtime images total | 15.5G | >= 38 GiB base floor (45 GiB conservative if catalog size unavailable) per fetch, >= 76 GiB for both (90 GiB conservative) |
| Pristine unbooted device dir | 17M each | unmeasured (see open questions) |
| Booted device dir | 1.6-1.9G each | unmeasured |
| 2 Pro Max + 2 Duo idle RAM | n/a (native) | ~15.5 GiB (Pro Max ~2.84 GiB ea, Duo ~4.89 GiB ea) |

Do not promise simultaneous boot of all four on small Linux hosts. Boot
on demand, use `simbox native boot <name> --wait-slot <seconds>`, or
freeze/thaw devices. Note: the fork script's disk hint probes only the
cwd filesystem (`df -Pk .`), not the x86sim data directory where
runtimes and devices actually live — check free space there yourself.

## Xcode / simbox limitations

- **No Pro Max type for the marketed name.** Xcode 27.2 has no
  `iPhone 19 Pro Max` simdevicetype; `iPhone 18 Pro Max` /
  `com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro-Max`-style
  naming is what `simctl list devicetypes` offers, and the model
  identifier (`iPhone19,3`) is the "19" lineage. The spec encodes this
  mapping once so nobody has to rediscover it.
- **Duo needs its own "s" runtime.** `24B91016s` supports iPhone Duo
  only. Treating the two builds as interchangeable breaks creates on
  both platforms; the spec pins each device to its runtime id/build.
- **simbox native is Linux-x86_64-only.** There is no maintained macOS
  simbox-native path for this PoC, so macOS deliberately uses native
  `simctl` instead of simbox. GNU/Linux `aarch64` hosts are unsupported
  by the x86sim backend for these devices.
- **`simctl create` duplicates names silently** (see the macOS section).
  Any tooling that creates devices by name must list-first, every time.
- **Duo has two displays.** Screenshot/record commands that omit
  `--display` fail on Duo; `--dual` on Linux captures both postures and
  writes `<stem>-folded.png` / `<stem>-unfolded.png` (not the `--out`
  path itself). Inner display dims are 2007x2853 portrait (canonical
  in the spec) = 2853x2007 landscape.

## Security and license

- **Text only in git.** Never commit Apple runtimes (`*.simruntime/`),
  disk images (`*.dmg`, `*.aar`), `Xcode.xip`/`*.pkg`/`*.app` downloads,
  `*.usdz` models (including `V68.usdz`), simbox saved-state images,
  simulator device directories, or screenshots that may contain personal
  data. `snapshots/.gitignore` covers these patterns under `snapshots/`;
  keep it that way and do not force-add ignored artifacts.
- **Each user supplies their own Apple software.** Install Xcode from
  Apple under your own account/license, and fetch runtimes directly from
  Apple (Xcode Components on macOS; `simbox native runtime fetch` on
  Linux). Nothing Apple-made transits this repository.
- **simbox is non-commercial only.** simbox may be used for personal,
  educational, and research purposes; commercial CI, SaaS, and hosting
  use require separate permission from the simbox authors. That means
  this snapshot PoC cannot simply be adopted as a hosted/multi-user CI
  device service — multi-user or commercial use needs a license
  conversation with simbox upstream first, or a non-simbox backend.
- **x86sim is external.** The x86sim engine (GPL-3.0 per simbox docs) is
  installed out-of-process via `simbox engine install --backend x86sim`;
  it is not vendored here.
- **Attribution.** This PoC references simbox by command and preset name
  only and copies no simbox source. If simbox code is ever referenced or
  adapted, preserve its NOTICE/attribution.

## Verification

```sh
scripts/fork-simbox-snapshot.sh --dry-run   # preview; creates nothing
scripts/fork-simbox-snapshot.sh             # fork (idempotent)
scripts/verify-simbox-snapshot.sh           # expect PASS, 4/4 devices
```

On macOS, verify also checks both runtime IDs in
`xcrun simctl list runtimes` and prints each device's UDID/state from
`simctl list devices -j`. On Linux it uses `simbox native devices`
(`--json` when available) plus `simbox native runtime list`, failing if
a build is not actually downloaded (`downloaded==true` / `LOCAL yes` —
catalog presence alone does not count). Both platforms report exact-name
duplicates and fail. Use `--prefix`/`--spec` on both scripts together if
you forked under different names.

Manual spot-checks:

```sh
xcrun simctl list devices | grep "Disposabl Snapshot"     # macOS
simbox native devices                                     # Linux
```

## Open questions

- **x86sim catalog dependence for `24B91016s` on Linux.** Whether the
  x86sim runtime catalog reliably carries both `24B8117` and the
  Duo-only `24B91016s` build over time is upstream-dependent; a missing
  catalog entry would block Duo forks on Linux only.
- **Unpinned engine and simbox clone.** `simbox engine install --backend x86sim` should
  pin `--tag`, and the simbox git clone should be pinned to a commit/tag
  (`git clone https://github.com/anshpay/simbox.git && cd simbox && pip install -e .`
  with a checked-out pin), once known-good versions are chosen for this
  snapshot; until then "same spec" does not guarantee "same engine bits".
- **Per-device disk size on Linux is unmeasured.** macOS numbers above
  are verified; Linux device-dir growth after boot/installs still needs
  a measurement pass before quoting host capacity.
- **Four-concurrent boot is unproven.** Idle RAM is documented
  (~15.5 GiB for 2+2), but booting all four at once — especially two
  Duos — on a small host is not yet demonstrated; prefer boot-on-demand.
