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

Implement the change, add or update tests for new behavior, and **hill-climb on UI changes using visual proofs** before pushing:

```sh
# Fast agent design hill-climb probe (contact sheet + DOM design audit across dark/light & mobile/desktop)
bun scripts/verify-proof.ts --sheet --base origin/main --routes "/" --viewports mobile,desktop
```

Open `.verify/sheet.png` (and `.verify/sheet-diff.png`) + `.verify/hillclimb.json` with `read_file`. Fix every P0/P1 layout, clipping, overflow, contrast, or hierarchy issue you see and re-run `--sheet` until clean.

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

### Verify or Generate the Before/After Video Proof

- CI's `pr-proof` job automatically runs:
  ```sh
  bun scripts/verify-proof.ts --base origin/main --no-peach --pr <pr> --post-pr --preview-url <preview_url>
  ```
- If `pr-proof` did not cover a custom interaction flow, or when a scripted interaction (`--steps`), targeted route, or multi-device Peach Canvas proof is needed (see `verify-proof`), run locally and attach:
  ```sh
  bun scripts/verify-proof.ts --base origin/main \
    --summary "What changed and what was verified" \
    [--routes "/,/?tab=chat"] \
    [--steps steps.json] \
    [--video <clip.mp4>] \
    [--attach-preview "<appId>:<previewSlug>"] \
    --post-pr
  ```
- **Actually inspect the proof.** Open `.verify/video-sheet.png`, `.verify/poster.png`, `.verify/proof.mp4`, and screenshots (or the media posted on the PR) and verify there are no visual regressions, clipping, overflow, contrast issues, or broken interactions. Never rubber-stamp.

### Post a Structured Post-PR Review Comment

Post a single, clear **Post-PR Review** comment on the PR (`gh pr comment <pr> --body ...`) with:

1. **Summary of Changes** — What changed and why.
2. **Live Preview & Video Proof** — Link the `preview_url`, note what was visually inspected in the Before/After video/contact sheet, and confirm zero regressions.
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
