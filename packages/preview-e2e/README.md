# Preview verification

GitHub Actions runs the web proof after the same-repository PR deployment. It builds the PR base commit with the deployed Exact SDK revision, then runs the suite against that build and the URL returned by the PR deploy. The job summary links one artifact with both HTML reports, screenshots, videos, JUnit results, and the base and candidate SHAs.

Install with `bun install --frozen-lockfile` and `bunx --no-install e2e-web install chromium`. To repeat locally against two served builds, run each command with its own URL.

```sh
E2E_TELEMETRY_DISABLED=1 PROOF_PHASE=before PROOF_WEB_URL=http://127.0.0.1:4173 bun run test --output .e2e/before
E2E_TELEMETRY_DISABLED=1 PROOF_PHASE=after PROOF_WEB_URL=http://127.0.0.1:4174 bun run test --output .e2e/after
```

For local or Boat native proof, pass the matching artifact as `PROOF_ANDROID_APP` (APK), `PROOF_IOS_APP` (simulator .app), or `PROOF_MAC_APP` (macOS .app). Pin the linked emulator with `PROOF_ANDROID_DEVICE` or simulator with `PROOF_IOS_DEVICE`, then run `bun run test --target android` or `--target ios`. macOS uses `--target macos` and requires Accessibility and Screen Recording access. Set `PROOF_PHASE=before` for baseline capture. The native smoke checks prove the composer and attachment control are visible. Complete the system picker interaction on each platform to verify native file selection.

On macOS, put a test fixture with a unique name in Downloads, set `PROOF_MAC_FIXTURE_NAME` to the visible filename, and run `bun run test --target macos --headed`. The scenario opens the system picker, selects the fixture, and checks that the filename appears and can be removed. It uses the English Downloads label.

When a different agent-device version is already running locally, give E2E its own daemon state, for example `AGENT_DEVICE_STATE_DIR="$(mktemp -d)" bun run test --target ios`, with the artifact and device variables set.

An OTA needs its own run on the existing compatible binary. Record the baseline, apply the candidate through its preview channel, and repeat the scenario on the same install with the new release active. The native smoke checks install the supplied artifact, so their results describe that build.
