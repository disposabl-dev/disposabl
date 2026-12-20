---
name: verify-proof
description: Build crisp native UIs with `@disposabl/kit/client/ui`, hill-climb on design with fast contact-sheet probes (`--sheet`), and verify every change with a reliable Before/After Preview Proof (`one check`, `one verify --fps`, dead-air trimmed video, and Peach Canvas screenshots) posted cleanly to the PR and Preview.
---

# Verify, Hill-Climb & Ship with Preview Proofs

Use this workflow for every feature, bug fix, UI update, or performance change — both in Disposabl itself and in generated apps/games. Agents MUST use the visual proof loop below to inspect and improve designs rather than guessing from code alone.

## 1. Build on `@disposabl/kit/client/ui` first
Import cross-platform, native-safe styled primitives from `@disposabl/kit/client/ui` instead of inventing raw inline layout CSS:
- `Screen` (auto `<UI.Scroll>` + safe areas — use `scroll={false}` only for full-bleed canvases/games) and `HScroll`
- `Button`, `Card`, `Section`, `ListRow`, `Badge`, `Segmented`, `Field`, `Input`, `TextArea`, `SwitchRow`, `EmptyState`, `Dialog`, `Sheet`
- Follow `one check` portability rules (`light-dark()` tokens, zero `backdrop-filter` / `-webkit-*` / `appearance` / HTML `title=`).

## 2. Fast Agent Design Hill-Climbing Loop (`--sheet`)
Before recording a full PR video or pushing, run the fast contact-sheet probe to visually iterate on layout, hierarchy, contrast, and responsive polish:

```sh
bun scripts/verify-proof.ts --sheet --routes "/,/?tab=apps" --viewports mobile,desktop
```

Add `--base origin/main` to generate a side-by-side Before vs. After contact sheet (`.verify/sheet-diff.png`).

What `--sheet` produces in seconds:
- `.verify/sheet.png` — single labeled contact sheet tiling every `viewport × route × theme (dark/light)` frame.
- `.verify/hillclimb.json` — compact machine-readable DOM design audit (`score` 0–100, P0/P1 issues with exact selectors for horizontal overflow, clipped text, undersized mobile touch targets, broken images, blank screens, and console errors).

**Hill-climb loop:**
1. Open `.verify/sheet.png` (and `.verify/sheet-diff.png` if `--base` was passed) + `.verify/hillclimb.json` with `read_file`.
2. Fix every P0/P1 finding and any visual hierarchy, spacing, alignment, or contrast issue you spot.
3. Re-run `bun scripts/verify-proof.ts --sheet` and re-inspect until the score is clean and the UI looks intentional across both dark and light modes.

## 3. Cover the change with a real test
- **UI / user flows**: Add or update a `*.one.test.ts` test under `apps/app/tests/` covering the changed interaction.
- **Core math, state machines, or game logic**: Add a `*.test.ts` unit or `fast-check` property test to cover edge cases.

## 4. Generate a Feature-Relevant Before / After Video Proof
**NEVER post a generic `/` walkthrough when the PR changes a different route, tab, modal, or interaction.** Target the exact changed screen with `--routes` and script the actual user journey with `--steps`:

```sh
bun scripts/verify-proof.ts --base origin/main \
  --routes "/<changed-route>" \
  --steps /tmp/pr-steps.json \
  --summary "Short human-readable summary of the demonstrated change"
```

When writing `--steps` JSON (`goto`, `click`, `type`, `scroll`, `theme`, `wait`, `snap`):
- Prefer explicit `selector` (e.g. `button[aria-label='...']`) over ambiguous `text` whenever multiple buttons share a prefix (e.g. `"Search"` vs `"Search & Buy"`, `"Connect"` vs `"Connected (2)"`).
- Watch stdout for `[verify-proof] WARN` missed-click messages on the `after` stage — any missed click on `after` means the script failed to exercise that interaction and MUST be fixed before posting.

What it captures automatically into `.verify/`:
- **Inline PR video** (`.verify/proof.mp4`): GitHub-ready H.264 MP4 (`<= 9.5 MB`), composed as a labeled **Before vs. After side-by-side video** when `--base` is set, with an injected gliding cursor + click rings and automatic `lavfi.scene_score` dead-air trimming (pass `--no-trim` to keep raw pauses, `--max-seconds 12` to cap duration, `--steps steps.json` to script exact clicks/typing/theme toggles, `--routes "/,/?tab=chat"` to target specific routes, or `--viewport desktop` for desktop).
- **Agent video review sheets**: `.verify/poster.png` + `.verify/video-sheet.png` (6 evenly-spaced frames from `proof.mp4` so agents can verify the full motion arc in one `read_file` call).
- `one check --format json`, `one verify --fps --json`, `bun test`, DOM design audit score, and Before/After PNG screenshots.

## 5. Visually inspect Before vs. After before shipping (Feature Relevance + Visual QA)
Open `.verify/proof.mp4` (frames), `.verify/video-sheet.png`, and key PNGs in `.verify/before/` and `.verify/after/` with `read_file` **before** passing `--post-pr`:
- **Feature Relevance Gate (P0):** Does the video unmistakably demonstrate the exact feature/fix in this PR (Before vs. After), with every scripted interaction visibly succeeding? Never rubber-stamp a generic `/` walkthrough that never opens the changed view!
- **Visual Quality Gate:** Does the change clearly solve the request without clutter, clipping, overflow, or contrast issues?
- Did any existing screen, theme, or metric regress compared to `Before`?
- If anything looks off or a step was missed, fix it and re-run before posting.

## 6. Attach to Preview & PR comment (with native inline GitHub video!)
Once clean, publish the exact same video + screenshots + checks to the Preview and/or PR:

```sh
bun scripts/verify-proof.ts --base origin/main \
  --summary "What changed and what was verified" \
  --attach-preview "<appId>:<previewSlug>" \
  --post-pr
```

This uploads the Before/After video + PNGs + check metrics to the Disposabl Preview (`Previews` tab) and posts a single pinned PR comment via `gh pr comment --attach` so GitHub renders an inline playable video player right at the top of the comment.
