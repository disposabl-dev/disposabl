---
name: disposabl-verify-preview
description: Verify a Disposabl PR preview by exercising the changed behavior on its deployed build and attaching reproducible evidence. Use for preview handoff, bug fixes, runtime changes, and E2E evidence.
---

# Verify a Disposabl preview

1. Write the behavior to prove as a short scenario with an expected result. For a bug fix, reproduce it on the PR base or the current release when practical. Use the same inputs, account role, viewport, or device on the preview.
2. Confirm the current GitHub deploy run and resolve the live URL from the Disposabl preview record. Use the run ID to tie the deployed merge commit to the current PR head. Exercise each changed surface that the preview provides, then refresh or relaunch if the change promises persistence.
3. Attach evidence to the PR or link a CI artifact. For UI changes, capture the interaction or before/after views with an assertion about the result. For API, CLI, and MCP changes, capture the redacted request or command, output, and exit status. Exercise actual Android, iOS, and desktop builds when native behavior is in scope. A phone-width browser verifies mobile web.
4. Report PASS, FAIL, or UNVERIFIED for each affected platform with the preview URL, commit, and evidence. Include the repro steps and any missing test account, fixture, or native build. Refresh the evidence after relevant changes to the PR.

## Exact checks and E2E proof

Run `bun exact.mjs verify` when the app uses Exact. Read its findings as well as the exit code. It checks the current build with the app's Exact tests and host-specific diagnostics. Use the change scenario below to verify the paired PR build and baseline.

- Use the repo's `packages/preview-e2e` suite when present. Its web check runs after the PR deploy, uses the exact PR base commit and the deploy job's candidate URL, and attaches both reports to the GitHub Actions run. Link the current check and artifact from the PR. Use the same scenario on both revisions and record what changed.
- For local or Boat native runs, supply the build job's exact APK, iOS simulator app, or macOS app for each revision, then run the scenario on the same emulator, simulator, or Mac. For other desktop targets, use the target platform's UI runner. Record the artifact or release ID, runtime assertions, and screenshots. A launch check proves launch and visible controls. Exercise the changed interaction to verify it.
- For an OTA, start with a compatible installed binary, record the baseline, apply the preview update, confirm its release ID is active, and repeat the scenario after relaunch. Keep preview accounts and fixtures isolated.
