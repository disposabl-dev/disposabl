---
name: upgrade-one
description: Manage One CLI & Peach toolchain versions across Disposabl (automatic latest tracking, 6-hour Boat snapshot refresh, and emergency version pinning). Use whenever the user asks about upgrading, refreshing, or pinning One or Peach.
---

# One & Peach Toolchain Auto-Sync

Disposabl and `create-disposabl-app` no longer pin `"one"` in `package.json` or hardcode `ONE_VERSION` in GitHub Actions:

1. **Local machines**: `scripts/install-one.ts` (invoked via `postinstall` and detached in `scripts/dev.ts`) installs `one` if missing and triggers a 6-hour-throttled, non-blocking background `one upgrade` when writable.
2. **GitHub Actions**: `.github/workflows/pipeline.yml`, `create-disposabl-app.yml`, and `publish-cli.yml` resolve `https://r2.rnxsim.com/one-cli/channels/latest` (~80ms) and key `one-cli`, `one-ota`, `one-native`, and `android-gradle` caches off that exact version.
3. **Boat sandboxes (new & existing)**:
   - `.github/workflows/refresh-sandbox-snapshot.yml` runs every 6 hours (`cron: '0 */6 * * *'`) via `bun scripts/refresh-sandbox-snapshot.ts --skip-if-unchanged` and `scripts/refresh-cubicle-snapshot.ts --skip-if-unchanged` to keep `disposabl-environment` updated with the latest `one` + `peach` CLI and runtime on both Boat and Cubicle.
   - `ensureSandbox()` in `packages/backend/convex/agent/sandbox.ts` (shared by Disposabl Agent, Mobile App, and `disposabl devices`) launches `/usr/local/sbin/disposabl-toolchain-sync` in the background (`systemd-run --no-block`), throttled to once every 6 hours, upgrading `one` atomically into root-owned `/opt/disposabl/bin/one` (immune to old-repo `bun install` downgrades) and upgrading `peach` without interrupting active sessions.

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
