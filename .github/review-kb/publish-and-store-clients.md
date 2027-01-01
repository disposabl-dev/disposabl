---
paths:
  - packages/backend/convex/publish/**
  - packages/backend/convex/connections/internal.ts
  - packages/backend/convex/lib/apple.ts
  - packages/backend/convex/lib/google.ts
  - packages/store-clients/**
  - apps/app/components/publish/**
  - packages/cli/publish.mjs
---
# App Store & Google Play Publishing Invariants

- **Ownership & Apple resource scoping:** Keep store linking/retargeting owner-only (`connectStoreNode`, `stage` identifier override, `syncStoreNode` promotion) and verify app ownership on every Apple resource ID (`versionId`, `phasedReleaseId`, `reviewSubmissionId`, `reviewId`, `externalMediaId`).
- **Secrets, inbound mail & webhooks:** Strip/seal `demoAccountPassword` in snapshots, `presentDraft`, and `dryRun`; verify inbound mail sender auth (`authserv-id` + DMARC, no ARC override, strict single-mailbox RFC 5322 `From:`); allowlist Apple webhook event types (isolate `BUILD_UPLOAD_STATE_UPDATED`).
- **Play edit leases & release/cycle safety:** Serialize Google Play edits via `playEditLockKey` (`client_email::packageName` in `withPlayEditLock`) with a lease heartbeat `< 10m` (`maxHoldMs` 8.5m); confirm `servingReleases` per track (strict `production` isolation without stranding testing tracks); reset reused `approved` cycles on new commits; keep live auto-approved Apple edits off active `rolling_out` `apple:version:<id>` keys.
- **CLI resolution & GitHub secret scoping:** In `packages/cli/publish.mjs`, normalize Open Graph `_` locales to BCP-47 `-` and prefer explicit/linked/manifest/custom dotted IDs over synthesized `app.packageName` and unlinked slugs; scope store secret collectors (`collectAppleStoreGithubSecrets` / `collectPlayStoreGithubSecrets`) so unrelated corrupt secrets do not block GitHub sync.
