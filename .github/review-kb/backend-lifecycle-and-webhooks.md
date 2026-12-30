---
paths:
  - packages/backend/convex/**
---
# Convex State Machines, Ownership & Webhook Invariants

- **Monotonic sequence & deletion safety:** Store `opSeq`/`configSeq` on permanent parent rows (never on deletable child rows like `APP_SLOTS` that `patchApp` removes when empty). Re-check freshly fetched state *after* external HTTP/OAuth calls (never reuse pre-fetch snapshots across reconnects). Inside late async cache/receipt writebacks, re-check that the parent user/app row still exists so deletions never resurrect orphaned records.
- **Auth, `_storage`, & overrides:** Derive callers via `requireUserId()`, verify target ownership before reading/mutating/deleting `_storage` IDs (never delete an unowned caller-supplied `_storage` ID on validation failure), and keep operator/migration functions `internal*`. Never conflate clearing an override (`null`) with disabling a feature — store an explicit `*Disabled` flag and honor it across both `setApp` and `syncApp`.
- **Webhooks & Convex queries:** Handle PR-close/branch-delete webhooks arriving while `pending` or before row creation, use monotonic watermarks with inclusive 1-second tie cutoffs (`<` rather than `<=` with `-1` hacks), and durably enqueue retries on transient upstream errors instead of returning `502`. Never rely on `Date.now()` inside cached Convex queries; use `.paginate()` for non-destructive batch scans (max 1 per function; destructive delete loops exempt).
- **Secrets & output chunking:** Redact secrets *before* truncating or chunking command output so tokens cannot split across boundaries.
