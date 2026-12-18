---
name: upgrade-one
description: Upgrade the One framework across Disposabl end to end (create-disposabl-app CI & npm release, disposabl repo & agent prompts, and the Boat sandbox snapshot). Use whenever the user asks for one upgrade, one update, upgrade one, or update one framework.
---

# Upgrade One Framework Across Disposabl

Follow this exact sequence to roll out a new One version cleanly across the starter template, Disposabl production, and the Boat sandbox snapshot.

## 1. Check Target Version & Upgrade Local CLI

```bash
TARGET_VERSION=$(npm view one version) # or the user-requested version
one upgrade --to "$TARGET_VERSION"
one --version
```

Inspect upstream release notes / commits (`gh api repos/onejs/one/commits?per_page=10`) to include a concise summary in PR descriptions.

## 2. Upgrade `create-disposabl-app` First

In `/Users/vivekbezawada/Work/create-disposabl-app` (on a fresh branch `chore/upgrade-one-<version>` from `origin/main`):

1. Update `"one"` in root `package.json` to `<version>`.
2. Update all `one-<old>-` cache keys in `.github/workflows/pipeline.yml` to `one-<version>-`.
3. Run `bun install` (updates `bun.lock` and verifies `scripts/install-one.ts`).
4. Verify:
   ```bash
   ./node_modules/.bin/one version
   bun run check
   bun run lint
   bun run --cwd apps/app format --no-write --check
   (cd apps/app && one check --target ios && one check --target android && one check --target macos)
   ```
5. Commit with `chore: upgrade One framework to <version>` (prefix `chore:` satisfies the changelog check without adding a customer `CHANGELOG.md` entry), push, open a PR, wait for checks, and merge to `main`.
   - Merging to `main` triggers `.github/workflows/create-disposabl-app.yml`, which packs `starter.tar` and publishes `create-disposabl-app@latest` to npm.

## 3. Update the Boat Snapshot

Read `SANDBOX_SNAPSHOT` from `packages/backend/convex/agent/config.ts` (currently `disposabl-lite-v4`).

```bash
# 1. Boot a clean sandbox from the current saved snapshot (no user secrets)
SANDBOX_ID=$(boat new --from disposabl-lite-v4 --no-env --name "one-upgrade-${TARGET_VERSION//./-}" --json \
  | jq -r 'select(.event=="created") | .id')

# 2. Upgrade One CLI inside the sandbox and verify
boat exec "$SANDBOX_ID" -- bash -lc \
  'export PATH="$HOME/.local/bin:$PATH"; one upgrade --to '"$TARGET_VERSION"' && one --version'

# 3. Overwrite the named saved snapshot in place
boat snapshot "$SANDBOX_ID" disposabl-lite-v4

# 4. Clean up the temporary sandbox
boat delete "$SANDBOX_ID" --yes
boat list
```

## 4. Upstream in `disposabl`

In `/Users/vivekbezawada/Work/disposabl` (use a clean git worktree from `origin/main` if the main working tree has unrelated in-progress edits):

1. Update `"one"` in root `package.json` to `<version>`.
2. Update all `one-<old>-` cache keys in `.github/workflows/pipeline.yml` to `one-<version>-`.
3. Update all `<old>` version references in `packages/backend/convex/agent/config.ts` to `<version>`.
4. Run `bun install` (updates `bun.lock`).
5. Verify:
   ```bash
   ./node_modules/.bin/one version
   bun run check
   bun run lint
   bun run --cwd apps/app format --no-write --check
   (cd apps/app && one check --target ios && one check --target android && one check --target macos)
   ```
6. Commit with `chore: upgrade One framework to <version>`, push branch `chore/upgrade-one-<version>`, open a PR referencing the `create-disposabl-app` PR, wait for checks, and merge to `main`.

## 5. Confirm Live Rollout

- Confirm both PRs merged to `main` and `create-disposabl-app` published the new version on npm (`npm view create-disposabl-app version`).
- Confirm `boat snapshots` shows `disposabl-lite-v4` `ready` from the upgrade sandbox and `boat list` has no leftover temp sandbox.
- Note: `one` upgrades are internal (`chore:`) — do **not** add customer-facing `CHANGELOG.md` entries.
