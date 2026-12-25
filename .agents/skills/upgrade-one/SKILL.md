---
name: upgrade-one
description: Manage One CLI & Peach toolchain versions across Disposabl (automatic latest tracking, 6-hour Convex sandbox template refresh, and emergency version pinning). Use whenever the user asks about upgrading, refreshing, or pinning One or Peach.
---

# One & Peach Toolchain Auto-Sync

Disposabl and `create-disposabl-app` no longer pin `"one"` in `package.json` or hardcode `ONE_VERSION` in GitHub Actions:

1. **Local machines**: `scripts/install-one.ts` (invoked via `postinstall` and detached in `scripts/dev.ts`) installs `one` if missing and triggers a 6-hour-throttled, non-blocking background `one upgrade` when writable.
2. **GitHub Actions**: `.github/workflows/pipeline.yml`, `create-disposabl-app.yml`, and `publish-cli.yml` resolve `https://r2.rnxsim.com/one-cli/channels/latest` (~80ms) and key `one-cli`, `one-ota`, `one-native`, and `android-gradle` caches off that exact version.
3. **Cubicle & Boat sandboxes (first-time setup & 6-hour refresh in Convex)**:
   - `packages/backend/convex/crons.ts` runs `internal.v2.agent.sandbox.refreshTemplates` every 6 hours, scheduling `refreshBoatTemplate` (Boat snapshot `disposabl-environment`) and `refreshCubicleTemplate` (memory-paused Cubicle template Box `disposabl-template-disposabl-environment`) in parallel.
   - Both actions handle first-time template creation from scratch (fetching `scripts/sandbox/setup-disposabl-sandbox.sh` and `scripts/peach-canvas.ts`) as well as incremental toolchain refreshes via `/usr/local/sbin/disposabl-toolchain-sync`.
   - Active user sandboxes also trigger a 6-hour-throttled non-blocking `/usr/local/sbin/disposabl-toolchain-sync` on boot/warm sync.

## Manual Commands

### Refresh Boat & Cubicle templates immediately via Convex

```bash
cd packages/backend
bunx convex run v2/agent/sandbox:refreshTemplates '{}'
# Or force a full setup rebuild for one or both providers:
bunx convex run v2/agent/sandbox:refreshTemplates '{"provider":"both","force":true}'
```

### Force local `one` upgrade immediately

```bash
one upgrade
```

### Emergency version pin (if upstream ships a regression)

- **GitHub Actions**: Set repository variable `ONE_VERSION` (e.g. `3.19.2`) in repo Settings → Secrets and variables → Actions → Variables. Clear it to resume tracking `latest`.
- **Local shell**: `ONE_VERSION=3.19.2 bun scripts/install-one.ts --strict` or `one upgrade --to 3.19.2`.
