---
name: upgrade-one
description: Manage One CLI & Peach toolchain versions across Disposabl (automatic latest tracking, 6-hour Boat snapshot refresh, and emergency version pinning). Use whenever the user asks about upgrading, refreshing, or pinning One or Peach.
---

# One & Peach Toolchain Auto-Sync

Disposabl and `create-disposabl-app` no longer pin `"one"` in `package.json` or hardcode `ONE_VERSION` in GitHub Actions:

1. **Local machines**: `scripts/install-one.ts` (invoked via `postinstall` and detached in `scripts/dev.ts`) installs `one` if missing and triggers a 6-hour-throttled, non-blocking background `one upgrade` when writable.
2. **GitHub Actions**: `.github/workflows/pipeline.yml`, `create-disposabl-app.yml`, and `publish-cli.yml` resolve `https://r2.rnxsim.com/one-cli/channels/latest` (~80ms) and key `one-cli`, `one-ota`, `one-native`, and `android-gradle` caches off that exact version.
3. **Cubicle & Boat sandboxes (new & existing)**:
   - `.github/workflows/refresh-sandbox-snapshot.yml` runs every 6 hours (`cron: '0 */6 * * *'`) via `bun scripts/refresh-cubicle-snapshot.ts --skip-if-unchanged` (which keeps the single memory-paused Cubicle template Box `disposabl-template-disposabl-environment` updated for instant RAM forks and removes any legacy Cubicle snapshots — zero `CUBICLE_SNAPSHOT_ID` env vars to manage) and `bun scripts/refresh-sandbox-snapshot.ts --skip-if-unchanged` (Boat `disposabl-environment`).
   - `ensureSandbox()` in `packages/backend/convex/agent/sandbox.ts` (shared by Disposabl Agent, Mobile App, and `disposabl devices`) forks the memory-paused Cubicle template Box by name for new users (with clean fallback to disk fork or base image) and resumes the user's persistent sandbox for existing users. It launches the single unified `/usr/local/sbin/disposabl-toolchain-sync` in the background (`systemd-run --no-block`), throttled to once every 6 hours, which installs `one` and `peach` (CLI + runtime) if missing or upgrades them atomically if present without interrupting active sessions.

## Manual Commands

### Refresh `disposabl-environment` immediately

```bash
bun scripts/refresh-sandbox-snapshot.ts
```

### Force local `one` upgrade immediately

```bash
one upgrade
```

### Emergency version pin (if upstream ships a regression)

- **GitHub Actions**: Set repository variable `ONE_VERSION` (e.g. `3.19.2`) in repo Settings → Secrets and variables → Actions → Variables. Clear it to resume tracking `latest`.
- **Local shell**: `ONE_VERSION=3.19.2 bun scripts/install-one.ts --strict` or `one upgrade --to 3.19.2`.
