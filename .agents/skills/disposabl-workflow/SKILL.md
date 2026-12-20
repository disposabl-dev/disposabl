---
name: disposabl-workflow
description: Default end-to-end workflow for working on Disposabl — isolated git worktree, design hill-climb probing, local checks and changelog, PR with automatic web preview, CI wait, verified Before/After video proof, structured Post-PR Risk Review, and risk-gated auto-merge or human handoff. Use whenever asked for any feature, bug fix, UI/design change, or update in a Disposabl repository.
---

# Disposabl End-to-End Delivery Workflow

Follow this workflow by default for every feature, bug fix, UI/design change, or update in a Disposabl repository.

## 1. Always Start in an Isolated Git Worktree

Never make edits directly on `main`.

- Check your current branch and worktree (`git branch --show-current`, `git worktree list`).
- If you are already in a dedicated non-`main` worktree for this task, stay on it.
- Otherwise, create a fresh worktree off the latest `origin/main` and install dependencies:

```sh
git fetch origin main
git worktree add ../disposabl-<short-slug> -b <type>/<short-slug> origin/main
cd ../disposabl-<short-slug>
bun install --frozen-lockfile
```

Use conventional branch prefixes (`feat/`, `fix/`, `chore/`, `docs/`, `refactor/`).

## 2. Build, Design Hill-Climb, Verify Locally & Update `CHANGELOG.md`

Implement the change, add or update tests for new behavior, and **hill-climb on UI changes using visual proofs targeted at the exact routes/screens you changed** before pushing:

```sh
# Fast agent design hill-climb probe — ALWAYS include the exact changed route(s), not just "/"
bun scripts/verify-proof.ts --sheet --base origin/main --routes "/,<changed-route>" --viewports mobile,desktop
```

Open `.verify/sheet.png` (and `.verify/sheet-diff.png`) + `.verify/hillclimb.json` with `read_file`. Confirm the changed UI is actually visible in the screenshots, fix every P0/P1 layout, clipping, overflow, contrast, or hierarchy issue you see, and re-run `--sheet` until clean.

Then run full local checks:

```sh
bun run check
bun run lint
bun run --cwd apps/app format --check
bun test packages/disposabl-kit/tests   # plus any targeted bun test / one verify checks
```

- **User-facing changes:** Follow the `disposabl-changelog` skill and add a concise, non-technical entry at the top of `CHANGELOG.md` so CI's `Check customer changelog` step passes.
- **Internal-only changes:** Skip `CHANGELOG.md` and prefix the PR title with `chore:`, `ci:`, `refactor:`, `docs:`, or `test:` (or apply the `skip-changelog` label).

## 3. Push Branch & Open PR — Automatic Preview

Commit cleanly, push the worktree branch, and open a PR against `main`:

```sh
git push -u origin HEAD
gh pr create --base main --title "<type>: <concise title>" --body "<summary>"
```

> **Web Previews are 100% automatic.** Pushing a branch or opening a same-repo PR triggers `.github/workflows/pipeline.yml`'s `web` job (`Deploy web preview`), which deploys a Convex preview named `<sanitized-branch>-<prNumber>` and publishes the live `preview_url`. **Do not manually create a preview.**

## 4. Wait for CI Checks

Wait for all PR checks (`web` and `pr-proof`) to finish:

- **In T3 Code:** Call `watch_pull_request` on the PR URL (do not poll or `sleep`).
- **In CLI workflows:** Run `gh pr checks <pr> --watch`.

If any check fails, inspect the failure logs, fix the issue on the same worktree branch, push, and re-wait until every check is green.

## 5. Post-PR Video Proof & Structured Risk Review

### Verify or Replace the Before/After Video Proof (Mandatory Feature Relevance Gate)

- CI's `pr-proof` job automatically runs a **generic default** walkthrough of `/`:
  ```sh
  bun scripts/verify-proof.ts --base origin/main --no-peach --pr <pr> --post-pr --preview-url <preview_url>
  ```
- **HARD GATE — Never accept an unrelated generic video:** CI's default `pr-proof` only walks `/` (Landing → Open Studio → Sign in). Whenever a PR changes **any** route, tab, sheet, modal, detail screen, or interactive flow not already exercised on `/` above the fold, CI's generic video **does NOT prove the PR** and MUST be replaced before posting your Post-PR Review.
- Generate and verify a feature-specific Before/After proof locally using `--routes` and `--steps` (and `--viewport desktop` or `mobile` to match where the feature shines), **inspect every frame first**, and then push it to the PR with `--post-pr`:
  ```sh
  # 1. Record locally first (without --post-pr) using a targeted route + steps JSON that exercises every new UI state
  bun scripts/verify-proof.ts --base origin/main --no-peach \
    --routes "/apps?app=pocket-chef" \
    --viewport desktop \
    --steps /tmp/pr-steps.json \
    --preview-url "<preview_url>" \
    --pr <pr> \
    --summary "Concise summary of the demonstrated feature flow"
  ```
- **Actually inspect EVERY frame for BOTH Feature Relevance AND Visual Quality.** Open `.verify/proof.mp4` (via `read_file` with video frames), `.verify/video-sheet.png`, and key `.verify/after/*.png` files and check ALL of:
  1. **Feature Relevance (P0 blocker):** Does the video visibly show the Before (`origin/main`) vs After (`HEAD`) difference for the *actual* feature changed in this PR? Did every scripted click/type/tab/modal step visibly succeed in the frames (check for any `[verify-proof] WARN` missed clicks)? If the video only shows unrelated generic screens (e.g. Home/Sign-in) or skipped a key step, **STOP, fix `--routes`/`--steps`, and re-record** before posting!
  2. **Visual Quality:** Zero regressions, clipping, overflow, contrast issues, or broken interactions across dark and light modes.
- Once verified locally, re-run with `--post-pr` (and `--preview-url <preview_url> --pr <pr>`) to replace the pinned `<!-- disposabl-verify-proof -->` comment on the PR with the feature-relevant Before/After video and screenshots.

### Post a Structured Post-PR Review Comment

Post a single, clear **Post-PR Review** comment on the PR (`gh pr comment <pr> --body ...`) with:

1. **Summary of Changes** — What changed and why.
2. **Live Preview & Video Proof** — Link the `preview_url` and the feature-specific video proof, explicitly listing the changed screens/interactions visually confirmed in the Before/After frames (never rubber-stamp a generic `/` walkthrough), and confirm zero regressions.
3. **Verification Results** — Status of CI (`web`, `pr-proof`), `bun run check`, `bun run lint`, formatting, tests, and DOM design audit score.
4. **Risk Verdict (`LOW RISK` or `HIGH RISK`)** — Explicit verdict with concrete rationale using the criteria below.

### Risk Classification Criteria

| Verdict | Criteria |
| --- | --- |
| **`LOW RISK`** | All CI checks pass, visual/video proof is inspected and clean with no regressions, **and** changes are small, well-scoped, and easily reversible (e.g., UI polish, copy/docs/skills, isolated bug fixes with tests, non-breaking component additions). |
| **`HIGH RISK`** | Touches **any** of: auth/permissions/OAuth/secrets/signing (`auth*`, `appSecrets`, `platformKeys`); billing/payments/credits (`payments*`, StoreKit); database schema, migrations, or state-machine breaking changes (`schema.ts`, `machines.ts`, `states.ts`); CI, release, OTA, or native-build pipelines (`.github/workflows/*`, `disposabl.json` runtime/platforms); core agent runner, sandbox, gateway, or CLI contracts; large cross-cutting refactors; major dependency upgrades; **or** any unresolved visual/test concern. |

When in doubt, classify as **`HIGH RISK`**.

## 6. Risk-Based Merge Gate & Cleanup

### If `LOW RISK` — Auto-Merge & Clean Up

1. Merge the PR and delete the remote branch:
   ```sh
   gh pr merge <pr> --squash --delete-branch
   ```
2. Return to the main repo checkout and remove the temporary worktree:
   ```sh
   git worktree remove <worktree-path>
   ```
3. Report back with the merged PR URL, live Preview / Video Proof summary, and why the change qualified as `LOW RISK`.

### If `HIGH RISK` — Hold for Human Approval

1. **Do NOT merge.** Leave the PR open and keep the worktree branch intact if follow-up edits may be requested.
2. Clearly highlight in both the PR review comment and your final reply:
   - Why the change is **`HIGH RISK`**
   - Links to the PR, live Preview URL, and Video Proof
   - A concise checklist of specific items requiring human review and sign-off before merging
