---
name: disposabl-visual-qa
description: Render and drive the enabled Disposabl clients, inspect screenshots and real interactions, fix release-blocking defects, and repeat before handoff or push.
---

# Disposabl Visual QA

Read `disposabl.json` first. Limit this visual pass to the enabled clients in `web`, `ios`, `android`, `macos`, `linux`, and `windows`. Read the app's instructions and Studio brief. Use the exact candidate source that will ship. Apply the visual rejection and reduced-motion rules in [Taste and Brand](../disposabl-taste-brand/SKILL.md#visual-rejection-rules).

## Render → screenshot → critique → fix → re-verify

1. **Render.** Use the app's normal entry point on each enabled client. Wait for real data, auth, or stage entry. Identify the current build or source revision.
2. **Screenshot.** Capture the states below with platform chrome when it matters. Open every required capture and inspect its actual pixels at the target size and zoom.
3. **Critique.** Compare with the brief, desired platform behavior, and the rejection criteria. Drive real interactions alongside the still images. Log reproduction and impact for each finding.
4. **Fix.** Address P0 first, then P1. Fix the shared source when the issue is shared. Preserve the native behavior that works on other targets.
5. **Re-verify.** Recapture the affected state in the same conditions. Re-run the failed action and the path into and out of it. Repeat on any other enabled host that shares the fix.

Use existing fixtures or a dedicated test account. Choose deterministic content for visual comparison and exercise real loading, saving, retry, and reload separately. Keep local evidence in the Exact app's ignored `.exact/` directory. Avoid capturing secrets or personal data.

## Capture and exercise the release candidate

| State | Capture | Drive |
| --- | --- | --- |
| Title or landing | First viewport or cold launch with its primary action. | Reach the first useful result or begin play from a fresh session. |
| Active or gameplay | Realistic data or a populated playable situation. | Complete the normal workflow or play through a stage and observe live feedback. |
| Secondary or modal | Detail, settings, pause, confirmation, and any interaction that changes the usable viewport. | Open, cancel, dismiss, navigate back, and verify focus or simulation resumes correctly. |
| First-Run and Empty | Initial sample or guidance, true empty, and zero matches for products with filters. | Start with own data and reach a useful state. |
| Loading and Error | Pending state and a representative failure or denial. | Retry successfully and preserve input. Drive Cancel for cancellable operations. |
| Dark and Light | At least the primary, active, and modal states in both schemes, or documented fixed appearance. | Change the setting while running where supported and check legibility and state. |

For web, cover a narrow touch viewport and a wide keyboard viewport. Verify direct entry and refresh on a secondary URL. On phones, check a narrow device, safe areas, actual touch targets, keyboard overlap, and supported orientations. On desktop, check minimum usable and comfortably wide window sizes, keyboard traversal, and pointer behavior.

Test persistence across the relevant boundary. Reload can test a web store or account state. Relaunch on the native target for native session and local save claims.

Record target, viewport or device, appearance, state, action, expected result, observed result, and evidence path. For a visual regression, save before and after captures under distinct paths.

### Apply three inspection passes

**Composition.** Read the screen at ordinary scale. Check where attention goes first, alignment, line lengths, section rhythm, and whether the primary action reads as primary.

**Stress.** Check real long strings, large text, a busy dataset, and safe areas. Use a narrow or short window and move the keyboard or modal through its open and closed states.

**Interaction.** Drive focus, activation, pending, completion, and back. Confirm the visual feedback and the actual state transition. Retry the action after a failure and confirm it can finish without duplicating work.

### Distinctiveness Pass

1. Name the signature moment from `.exact/studio-brief.md` and locate it in the capture.
2. Name three visible elements unique to this product.
3. Could the result pass for a starter template with the logo swapped? A yes is a P1 rejection.

For games, treat these as P1 gates. Show at least five visible depth planes and zero rectangle-only sprites. Hear the cues and verify dispatch on an audio host. Measure each scrolling stage at 180 tiles or wider. Confirm touch controls leave the bottom 20% of the play band clear and frame pacing stays smooth in the busiest encounter.

## Exact verification commands

Run from the Exact app directory, usually `apps/apps`. Check runner requirements in `bun exact.mjs --help` and the SDK's `docs/start-here.md`.

- **Boat R2 and Chromium.** In a fresh shell, source `"$HOME/.local/share/exact-r2-kit/env.sh"` and put `$HOME/.local/bin` on `PATH`. Confirm the cached SDK and web tools are ready. Browser-backed checks need a runnable Chromium carrier and its system libraries. If the pinned Playwright carrier is unavailable, set `CHROME` to a working Chromium executable. Check the browser launch result before claiming visual evidence.
- **Server precondition.** Standard Exact web `verify`, `test`, and `agent` build and serve their own copy. Start required external services for the enabled flow, such as the chosen Convex preview or local backend, and confirm the configured origin is reachable. Treat a server precondition or startup failure as a blocked runtime check.
- **Android runner.** Use an authorized Android runner with a configured emulator or device and the intended `ANDROID_SERIAL`. `verify android` builds the APK for its checks. `test android` and `agent android` drive an APK built and installed with `bun exact.mjs android`. In Boat, run web and local checks and leave native builds to GitHub Actions.
- **Evidence.** Report local checks, native runtime, hosted CI, and publication separately. Mark an unavailable lane unverified with its actual blocker.

| Enabled client | Baseline command |
| --- | --- |
| Web | `bun exact.mjs verify web`. Bare `bun exact.mjs verify` selects web when the manifest names web or defaults to it. Prefer the explicit target. |
| iOS | `bun exact.mjs verify ios` on a supported Mac and iOS Simulator. |
| Android | `bun exact.mjs verify android` with a configured emulator or device. Read the Android coverage limits in its report and capture the actual app separately as needed. |
| Windows | `bun exact.mjs verify windows` on a supported Windows runner. |
| macOS | `bun exact.mjs test macos`, then `bun exact.mjs agent macos --chrome platform "clock data" "screenshot .exact/mac.png window"`. |
| Linux | `bun exact.mjs linux`, then `bun exact.mjs test linux`. For headless evidence, `bun exact.mjs agent linux "screenshot .exact/linux.png"`. Exercise window behavior from a desktop session. |

Exact's common `verify` flow runs Contract tests and host-supported first-screen, test-end, and relaunch checks. Read the whole report and inspect captures under `.exact/verify/` when produced. A passing exit code can accompany counted findings. Drive any uncovered state yourself.

`check both` is an agent operation for both appearance schemes on supported hosts such as web and iOS. `screenshot <file>` is an agent operation. On iOS the `window` suffix includes native chrome. Run a web drive at the target viewport.

```sh
bun exact.mjs agent web --size 390x844 "clock data" "clock settle" "check both" "screenshot .exact/web-first.png"
```

Use stable `testId` values to drive actions. To set an appearance, use `prefer prefers-color-scheme dark` or `prefer prefers-color-scheme light` before the capture. Drive `prefer prefers-reduced-motion reduce` on supported hosts and inspect the behavior against [Taste and Brand](../disposabl-taste-brand/SKILL.md#depth-motion-and-host-conventions).

Use the installed device and browser interfaces required by the host environment for live test and evidence. Coordinate device ownership if another run is already using it. Native pointer chords, keyboard, platform dialogs, screen readers, haptics, audio, and graphical window behavior may require a live host.

## Reject and fix P0

P0 blocks the core experience, risks data, or prevents a compliant release.

- Crash, dead primary button, redirect loop, trapped modal, irrecoverable error, failed retry, failed save, or data loss on an advertised resume path.
- Unusable core flow at a supported viewport, such as an obscured primary button or a mandatory keyboard field that cannot be reached.
- Account leakage, wrong-user data, or a broken mandatory account deletion path. Disallowed mobile billing or sideload steering is a release blocker.
- A game that cannot start, be controlled, progress, end, pause, or retry. Reject stuck held input, missed short action taps, unplayable collision or physics, and failed simultaneous movement plus action on a supported touch host.
- A public web route that cannot be fetched directly, serves the wrong document or status, or exposes data intended to be private.

## Reject and fix P1

Fix material visual defects against the Taste and Brand criteria and apply the Distinctiveness Pass above. Also reject these workflow defects.

- Misleading empty or loading states, an unannounced result, or secondary controls with dead or surprising behavior.
- Missing game feedback for core events or an unreliable saved best score.
- Missing or wrong public title, description, canonical, Open Graph, or Twitter tags. Flag duplicate tags, broken share images, mismatched JSON-LD, and empty public HTML where the route should render content.

## Target-specific proof

- **Web discovery.** Fetch the served HTML for relevant public routes. Inspect actual `<head>`, metadata values, body landmarks, canonical and asset URLs, and JSON-LD. Drive navigation and fresh entry. Keep signed-in content behind the intended authorization.
- **Store flows.** Drive sign-in, reentry, and in-app account deletion if enabled, using a disposable account. For payments, use an authorized test environment and check entitlement, cancellation, and restore on stores that support it. Check the current rules for the targeted distribution and storefront.
- **Games.** Record the title → play → progress → pause/resume → game over or completion → retry loop. Demonstrate a simultaneous two-contact movement/action chord on each enabled touch host, including the running Android APK. Also test reverse release order, interruption, keyboard control where supported, and best-score persistence.

### Evidence examples

| Claim | Evidence to keep |
| --- | --- |
| Responsive public route | Narrow and wide captures, direct route status, and confirmation that required metadata matches the route. |
| Native dialog works | Capture with platform chrome, dismissal and confirmed outcome, and the resulting focus or restored screen. |
| Two-thumb controls work | Recording or touch trace that shows movement continuing through an independent action press and lift. |
| Error recovery works | Failed operation with input intact, a successful retry, and the resulting saved state after reopening. |
| Accessibility setting works | Capture with enlarged content or higher contrast, plus a driven primary action in that setting. |

Use compact per-target notes. A web pass can report the viewport, scheme, action, and evidence path in one line. For a missing host, record which installed runner, device, or permission blocked the check.

## Completion evidence

- Keep final screenshots for the enabled targets exercised. Keep a recording or interaction trace when the claim depends on motion, timing, or simultaneous input.
- Report the commands and results with the four evidence lanes above.
- A build, test badge, or screenshot alone cannot establish a working flow. Release candidates with a reproducible P0 or P1 need a fix and a clean rerun.
- Re-open the final screenshots after the last change. Make sure the evidence corresponds to the commit or working tree going into delivery.
- Include the route or action that produced each screenshot so another person can reproduce the result.
- When a tool or target blocks verification, record its error and available evidence. Follow the authorized delivery path in [disposabl-build-app](../disposabl-build-app/SKILL.md) and keep the limitation visible.
