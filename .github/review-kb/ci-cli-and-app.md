---
paths:
  - .github/workflows/**
  - packages/cli/**
  - apps/app/**
  - scripts/**
---
# CI Secret-Scoping, CLI Contracts & App Refactor Invariants

- **CI step secret isolation & wiring:** Keep `one check`, `lint`, `test`, and `one updates publish` completely isolated from `CONVEX_DEPLOY_KEY`, signing keystores, and store keys (never merge check steps into packaging steps that inherit release secrets). Verify every env var read by a script is explicitly wired in workflow YAML, path-skip filters cover all `turbo.json` build inputs, and PR-close cleanup cancels/awaits in-flight preview deploys.
- **CLI contracts (`packages/cli/**`):** Emit valid JSON on error paths and set non-zero exit codes before formatting `--json` output. Keep dual flag parsers (`--port=<n>` and `--port <n>`, omitted vs blank `--flag ""`) symmetric. Use `@disposabl/kit/cli`'s `openHttpUrl` (scheme validation + `spawn` `'error'` listener). When removing or renaming any CLI subcommand/flag, grep backend error/recovery strings (e.g., `sandboxCore.ts`) for stale hints.
- **Dev launcher (`scripts/dev.ts`):** Never run `scripts/dev.ts` under `bun --watch` when spawning long-lived Canvas children (hard-reload skips `SIGINT`/`SIGTERM` cleanup); use an in-process watcher on `disposabl.json` with serialized `one dev` restart + post-ready Canvas resync.
- **Native overrides & DRY UI refactors (`apps/app/**`):** Never delete `*.android.tsx`/`*.ios.tsx`/`*.macos.tsx` overrides without verifying `one build --target <platform>` / `@one/native-compiler` target support. Preserve shared synchronous ref-lock keys (`useBusyTask` / `exclusive: true`) across concurrent settings mutations.
