---
name: disposabl-workflow
description: Default end-to-end workflow for working on Disposabl — isolated git worktree, design hill-climb probing, local checks and changelog, PR with automatic web preview, Hybrid Two-Layer Proof v2 with assertions & SHA attestation, confidence-gated auto-merge or human handoff, and GitHub-Issues error/feedback resolution. Use whenever asked for any feature, bug fix, UI/design change, or update in a Disposabl repository.
---

# Disposabl End-to-End Delivery Workflow

Follow the shared workflow in `node_modules/@disposabl/kit/docs/workflow.md` and the review guide in `node_modules/@disposabl/kit/docs/code-review.md` by default for every feature, bug fix, UI/design change, or update in a Disposabl repository.

## 0. Execute End-to-End Autonomously (Do Not Pause Mid-Pipeline)

Once the user asks for a change, run **Steps 1 → 6 continuously without stopping to ask** whether to run tests, update `CHANGELOG.md`, commit, push, open a PR, run a fresh-subagent code review, record Proof v2, watch CI, or merge an approved/low-risk PR:

- **Ask up front** only if a missing product decision would materially change what you build.
- **Keep changes minimal and upstream shared fixes:** Avoid speculative UI/modals or broad refactors beyond what was asked. When a change belongs in `@disposabl/kit` or the starter (`create-disposabl-app`), land it upstream first and bump `@disposabl/kit` in `disposabl`.
- **Parallel fresh-subagent code review:** Always spawn a **fresh subagent** (zero author conversation/reasoning; read-only access to the repo at PR head, the diff, current review threads, and `node_modules/@disposabl/kit/docs/code-review.md`) in parallel with CI and any review bots. Human review comments always take highest priority.
- **Auto-merge vs. Human Handoff**:
  - **Tier 1 (`LOW RISK` or approved non-sensitive PR)** → merge automatically once CI is green, all human & `P0`/`P1` findings are resolved, and proof SHA matches `HEAD`, then verify `MERGED` before removing the worktree and branch.
  - **Tier 3 (`HIGH RISK`)** (protected paths like DB schema cutovers/auth/payments/secrets/CI/verifier/native configs without explicit human approval, >25 files / >1000 LOC, or confidence `< 90`) → push, post Proof v2, wait for CI + reviews, and **leave the PR open** for human review and merge.

## 1. Always Start in an Isolated Git Worktree

Never make edits directly in the main checkout.

- Check your current branch and worktree (`git branch --show-current`, `git worktree list`).
- If you are already in a dedicated non-`main` worktree for this task, stay on it.
- Otherwise, fetch the latest `origin/main` and create a fresh `disposabl/<slug>` worktree:

```sh
git fetch origin main && \
  git worktree add ../disposabl-<slug> -b disposabl/<slug> origin/main && \
  cd ../disposabl-<slug> && \
  if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
```

When resolving a GitHub Issue (from user bug reports, feedback, or runtime crash telemetry), reference `Fixes #<number>` in the PR body so the issue closes automatically on merge and enables the **Red-on-Base** regression test check.

## 2. Build, Design Hill-Climb, Verify Locally & Update `CHANGELOG.md`

Implement the change, add or update tests for new behavior, and for UI changes **hill-climb using visual proofs targeted at the exact routes/screens you changed** before pushing:

```sh
# Fast agent design hill-climb probe — ALWAYS include the exact changed route(s), not just "/"
bun scripts/verify-proof.ts --sheet --base origin/main --routes "/,<changed-route>" --viewports mobile,desktop
```

Open `.verify/sheet.png` (and `.verify/sheet-diff.png`) + `.verify/hillclimb.json` with `read_file`. Fix every P0/P1 layout, clipping, overflow, contrast, or hierarchy issue you see, and re-run `--sheet` until clean.

Then run full local checks:

```sh
bun run check
bun run lint
bun run --cwd apps/app format --check
bun test ./tests/   # plus any targeted backend / one verify checks
```

- **User-facing changes:** Follow the `disposabl-changelog` skill and add a concise, non-technical entry at the top of `CHANGELOG.md` so CI's `Check customer changelog` step passes.
- **Internal-only changes:** Skip `CHANGELOG.md` and prefix the PR title with `chore:`, `ci:`, `refactor:`, `docs:`, or `test:` (or apply the `skip-changelog` label).

### Mandatory Custom App Icon Gate (Generated Apps Only — Never Ship the Disposabl Logo)

Every **newly generated app** must replace the default starter `apps/app/public/app-icon.png` (SHA-256 `8f1e324b5a1865f0d56a120696fe2d3fae62802e4f176baa3840fb9693abdbe3`) with its own bespoke square 1024×1024 PNG logo (do **not** change Disposabl's own repo icon). Native iOS/Android/macOS icons, web favicon, OG image, `AppLogo`, Welcome, and Auth screens all load `apps/app/public/app-icon.png` — writing only `app-icon.svg` or setting `disposabl.json` `icon` still leaves the Disposabl logo in place.

1. Create a full-bleed square vector emblem at `apps/app/public/app-icon.svg`, keep `disposabl.json` `icon` as `"./public/app-icon.png"`, and rasterize it to 1024×1024 `apps/app/public/app-icon.png` (e.g. `rsvg-convert`, headless `google-chrome --headless=new`, `magick`, or macOS `qlmanage -t -s 1024`). If using `create-disposabl-app --icon`, pass the 1024×1024 PNG (or verify SVG rasterization succeeded).
2. Upload `apps/app/public/app-icon.png` to Disposabl (`disposabl apps create-icon-upload-url --no-update` → `POST` PNG → `disposabl apps update-branding --no-update`), and confirm `disposabl apps get` returns a non-empty `.app.iconUrl`.
3. Visually inspect `apps/app/public/app-icon.png` via `read_file` and run this portable gate before review and `git push`:

```sh
bun -e 'const fs=require("node:fs"),c=require("node:crypto"),b=fs.readFileSync("apps/app/public/app-icon.png"),sha=c.createHash("sha256").update(b).digest("hex");if(b.subarray(0,8).toString("hex")!=="89504e470d0a1a0a")throw new Error("app-icon.png is not a valid PNG");const w=b.readUInt32BE(16),h=b.readUInt32BE(20);if(w<512||h<512||w!==h)throw new Error(`app-icon.png must be square >=512x512 (got ${w}x${h})`);if(sha==="8f1e324b5a1865f0d56a120696fe2d3fae62802e4f176baa3840fb9693abdbe3")throw new Error("app-icon.png is still the default Disposabl starter icon!");console.log("app-icon OK:",w+"x"+h,sha.slice(0,12));'
```

## 3. Push Branch & Open PR — Automatic Preview & Hybrid Proof Gate

Commit cleanly, push the worktree branch, and open a PR against `main`:

```sh
git push -u origin HEAD
gh pr create --base main --title "<type>: <concise title>" --body "<summary>"
```

- **In T3 Code:** Immediately call `link_pull_request` on the created PR URL, record and post Layer-1 Proof v2 (Step 4) if UI changed, then call `watch_pull_request` so CI wakes you reactively (never poll or sleep).

> **Web Previews and Hybrid Proof v2 are automatic:**
> - Pushing a branch or opening a same-repo PR triggers `.github/workflows/pipeline.yml`'s `web` job (`Deploy web preview`), which deploys a Convex preview and publishes `preview_url`.
> - `pr-proof` runs the **Layer-2 Proof Gate** (`--mode verify-manifest`) first (~15s):
>   - **Non-UI PRs** (backend, docs, skills, scripts, CLI): skips headless browser recording completely and validates deterministic checks + anti-tampering + Red-on-Base regression tests!
>   - **UI PRs with a fresh Layer-1 proof** matching `head.sha`: verifies the embedded `proof.json` manifest & contract in ~15s with zero redundant browser run!
>   - **UI PRs without a Layer-1 proof**: runs a lean `ci-smoke` fallback against `preview_url` (zero duplicate test runs).

## 4. Record Feature-Specific Proof v2 (Layer 1 — Mandatory for UI Changes)

Whenever a PR changes **any** route, tab, sheet, modal, detail screen, or interactive flow, record a **feature-specific Proof v2** using `--routes` and assertion-enabled `--steps` (`click`, `type`, `assertVisible`, `assertText`, `assertAbsent`, `assertUrl`, `assertNetwork`, `reload`), **inspect every frame first**, and post it to the PR with `--post-pr`:

```sh
# 1. Record locally first (with real assertions + action-effect tracing)
bun scripts/verify-proof.ts --base origin/main --no-peach \
  --routes "/<changed-route>" \
  --viewport desktop \
  --steps /tmp/pr-steps.json \
  --preview-url "<preview_url>" \
  --pr <pr> \
  --summary "Concise summary of the demonstrated feature flow"
```

Inspect `.verify/proof.mp4` (or `.verify/video-sheet.png`), `.verify/proof.json`, and `.verify/after/*.png`:
1. **Feature Relevance & Assertions (P0):** Every click/type step succeeded with visible effect (`stepTrace` all `ok: true`), every `assert*` passed, zero HTTP 4xx/5xx or console errors, and the video clearly shows Before (`origin/main`) vs After (`HEAD`) for the changed feature.
2. **Native Fidelity:** For shared or mobile-specific UI (`*.ios.tsx` / `*.android.tsx`), capture on Disposabl Canvas (drop `--no-peach`) or native simulators so the `native-platform-proof` claim is `held` rather than `unverified`.
3. Once clean, re-run with `--post-pr` to embed the SHA-bound `proof.json` manifest + inline video on the PR (and pass `--save-flow .verify/flows/<name>.json` for key journeys you want replayed deterministically in the future).

## 5. Wait for CI Checks

Wait for all PR checks (`web`, `pr-proof`) to finish:
- **In T3 Code:** Call `watch_pull_request` on the PR URL (never poll or `sleep`).
- **In CLI workflows:** Run `gh pr checks <pr> --watch`.

If a localized test/lint/assertion failure occurs, fix it on the same branch and re-verify (hard cap: **max 2 autonomous repair rounds** — if still failing after 2 rounds, escalate to human review with full diagnostic context).

## 6. Post-PR Risk Review & Calibrated Merge Gate

Inspect the `proof.json` Confidence Score (`0–100`), Verdict (`held | broken | needs_human | unverified`), and Merge Tier, then post a concise **Post-PR Review** comment summarizing:
1. **What Changed & Why** (2–4 plain-English accomplishment stops)
2. **Live Preview & Proof v2** (`preview_url`, video proof, claims held, confidence score)
3. **Verification Results** (`web`, `pr-proof`, checks, tests, DOM design score, Red-on-Base if bugfix)
4. **Risk Verdict (`LOW RISK` or `HIGH RISK`)**

| Merge Tier / Verdict | Criteria | Action |
| --- | --- | --- |
| **Tier 1 — Auto-Merge (`LOW RISK`)** | All CI checks green, zero unresolved human or `P0`/`P1` review findings, expected reviews complete on PR head (fresh-subagent Disposabl review + review bots), proof `headSha` matches PR head, all contract claims `held`, confidence `>= 90`, zero protected-path vetoes | `gh pr merge <pr> --squash` → confirm GitHub `state == MERGED` → `cd <main-checkout> && git worktree remove <path> && git branch -D <branch> && git pull --ff-only origin main` |
| **Tier 2 — Auto-Fix (max 2 rounds)** | Localized machine-actionable check/test/assertion/P0 UI failure with zero protected-path vetoes | Fix root cause, re-prove, push (cap at 2 rounds, then escalate) |
| **Tier 3 — Human Decision Card (`HIGH RISK`)** | Touches protected paths (auth/secrets, billing/payments, DB schema/state machines, CI/verifier/proof-contract, native release configs), >25 files / >1000 LOC, tampering veto, `unverified` native claim, or confidence `< 90` | **Do NOT merge.** Hold PR open with live Preview URL, Proof video, and the 1–2 specific calls needing human sign-off |

## 7. Surface-Aware Merged `main` Delivery

Once merged to `main`, `pipeline.yml` automatically delivers only what changed:
- **Backend / docs / skills / scripts / web-only merges** → Web/Convex deploy only (**skips ALL native builds and mobile OTAs**).
- **Mobile JS / shared UI merges** → Web + **OTA-only** for mobile (~20s, zero mobile native builds) + macOS Sparkle DMG only if macOS-affecting UI changed.
- **Platform-native merges** → Only the affected platform(s) build native binaries, while mobile OTA runs **in parallel** (never waiting behind Android) and records per-platform native baselines via Git notes refs (`refs/notes/disposabl-native-baseline-<platform>`).
