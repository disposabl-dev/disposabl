---
name: disposabl-verify-preview
description: Exercise a deployed Disposabl preview, compare the same scenario before and after, and attach evidence to the PR. Use for runtime changes, bug fixes, and preview handoff.
---

# Verify a Disposabl preview

1. **Turn the PR claims into scenarios.** Choose the shortest sequence that demonstrates each changed behavior. Write down the actions and expected result. For a fix, make the scenario reproduce the problem on the base.
2. **Identify both builds.** Resolve the preview URL from Disposabl and use the GitHub Actions run to match its deployed commit to the current PR head. Use the PR base or the current release for comparison and record which one you exercised. Use the same inputs, test data, viewport, and account role on both. Use an isolated preview account for signed-in flows.
3. **Run the scenarios yourself.** Drive a real browser for web. Install and exercise native builds on their target devices or simulators. Run the actual command or request for CLI, API, and MCP changes. Assert what the user can observe, including persistence after refresh, navigation, or relaunch when relevant. If you cannot run one side safely, record which side and why.
4. **Capture the evidence.** Save paired screenshots at the same viewport and state for visual changes. Record the shortest interaction that shows transitions or motion. For nonvisual changes, save the actual command or request, output, and assertion. Keep credentials and real user data out of captures.
5. **Publish the evidence with the PR.** Add or refresh a **Preview verification** section with the preview URL, checked head and deployed commit, base used, scenario results, and evidence links. Use PR attachments, a GitHub Actions artifact, or immutable repo links. Keep binary evidence outside the feature diff. Report PASS, FAIL, or UNVERIFIED for each affected platform. A phone-width browser is mobile web. Update evidence when a relevant change is redeployed.

A useful entry reads like this. **Desktop web · PASS** — At 1280 × 800, select Dark, open Downloads, then reload. Dark remains selected and the page stays dark. Link the matching before/after captures and any short recording.
