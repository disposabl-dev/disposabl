---
name: verify-proof
description: Build crisp native UIs with `@disposabl/kit/client/ui` and verify every change with a reliable Before/After Preview Proof (`one check`, `one verify --fps`, optional `fast-check` property tests, and Peach Canvas screenshots) posted cleanly to the PR and Preview.
---

# Verify & Ship with Preview Proofs

Use this workflow for every feature, bug fix, UI update, or performance change — both in Disposabl itself and in generated apps/games.

## 1. Build on `@disposabl/kit/client/ui` first
Import cross-platform, native-safe styled primitives from `@disposabl/kit/client/ui` instead of inventing raw inline layout CSS:
- `Screen` (auto `<UI.Scroll>` + safe areas — use `scroll={false}` only for full-bleed canvases/games) and `HScroll`
- `Button`, `Card`, `Section`, `ListRow`, `Badge`, `Segmented`, `Field`, `Input`, `TextArea`, `SwitchRow`, `EmptyState`, `Dialog`, `Sheet`
- Follow `one check` portability rules (`light-dark()` tokens, zero `backdrop-filter` / `-webkit-*` / `appearance` / HTML `title=`).

## 2. Cover the change with a real test
- **UI / user flows**: Add or update a `*.one.test.ts` test under `apps/app/tests/` covering the changed interaction.
- **Core math, state machines, or game logic**: When logic has edge cases (totals, dates, reducers, scoring, physics bounds, out-of-order state), add a small `fast-check` property test (`*.test.ts`) to fuzz random inputs and action sequences.

## 3. Generate the Before / After Proof
Run one command from the repository root:

```sh
bun scripts/verify-proof.ts --base main --summary "Short human-readable summary of what changed"
```

What it captures automatically into `.verify/`:
- `one check --format json` (types + cross-platform portability)
- `one verify --fps --json` (flow tests, layout overflows, clipped text, slow frames)
- `bun test` (unit & `fast-check` property tests when present)
- `peach-canvas` screenshots + console errors on representative iOS, Android, and Duo devices (when Peach Canvas is running locally; pass `--all` for all 10 devices or `--no-peach` in headless CI)

## 4. Visually inspect Before vs. After before shipping
Open the PNGs in `.verify/before/` and `.verify/after/` with `read_file`:
- Does the change clearly solve the request without clutter, clipping, overflow, or contrast issues?
- Did any existing screen or metric regress compared to `Before`?
- If anything looks off, fix it and re-run `bun scripts/verify-proof.ts --base main`.

## 5. Attach to Preview & PR comment
Once clean, publish the exact same proof to the Preview and/or PR:

```sh
bun scripts/verify-proof.ts --base main \
  --summary "What changed and what was verified" \
  --attach-preview "<appId>:<previewSlug>" \
  --post-pr
```

This uploads the Before/After visuals + check metrics to the Disposabl Preview (`Previews` tab) and updates one single pinned Before/After comment on the PR.
