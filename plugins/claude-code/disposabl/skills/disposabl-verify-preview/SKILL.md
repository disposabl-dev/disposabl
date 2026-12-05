---
name: disposabl-verify-preview
description: Verify a Disposabl PR preview by exercising the changed behavior on its deployed build and attaching reproducible evidence. Use for preview handoff, bug fixes, runtime changes, and Blacksmith Proof results.
---

# Verify a Disposabl preview

1. Write the behavior to prove as a short scenario with an expected result. For a bug fix, reproduce it on the PR base or the current release when practical. Use the same inputs, account role, viewport, or device on the preview.
2. Confirm the current GitHub deploy run and resolve the live URL from the Disposabl preview record. Use the run ID to tie the deployed merge commit to the current PR head. Exercise each changed surface that the preview provides, then refresh or relaunch if the change promises persistence.
3. Attach evidence to the PR or link a CI artifact. For UI changes, capture the interaction or before/after views with an assertion about the result. For API, CLI, and MCP changes, capture the redacted request or command, output, and exit status. Exercise actual Android, iOS, and desktop builds when native behavior is in scope. A phone-width browser verifies mobile web.
4. Report PASS, FAIL, or UNVERIFIED for each affected platform with the preview URL, commit, and evidence. Include the repro steps and any missing test account, fixture, or native build. Refresh the evidence after relevant changes to the PR.

## Blacksmith Proof

Use Proof when the repo already has it enabled. It runs a scenario in a Linux sandbox and can put before/after screenshots, recordings, or command output on the PR. Give it the concrete behavior and safe test fixtures. Read the resulting scenario and evidence for the current revision before counting it as verified. A skipped check means the scenario still needs direct verification. Verify native Apple apps on their target devices or simulators.

Blacksmith supports automatic runs on draft and ready PRs and on-demand runs from the PR. Its optional `.blacksmith/PROOF.md` on the base branch controls automatic run selection. Use isolated preview accounts and redact credentials from evidence. [Proof documentation](https://docs.blacksmith.sh/proof/overview) · [Automatic run rules](https://docs.blacksmith.sh/proof/proof-md)
