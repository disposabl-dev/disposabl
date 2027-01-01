---
paths:
  - packages/backend/convex/agent/**
  - packages/backend/convex/billing.ts
  - packages/backend/convex/canvas.ts
  - packages/backend/convex/payments.ts
  - packages/backend/convex/usage.ts
  - packages/backend/convex/components/agent/**
  - scripts/disposabl-canvas.ts
  - scripts/sandbox/**
---
# Sandbox Orchestration, Canvas Daemon & Billing Invariants

- **Sandbox lifecycle & pause/resume races:**
  - Never revoke a sandbox's managed API key permanently when a box is temporarily missing or transient `403`/`5xx` occurs — doing so kills metering forever.
  - `stopCanvasSandbox` / `ensureCubicle` must prevent `pauseBox` from interrupting active follow-up turns (best-effort `postStop` resume with swallowed errors is NOT sufficient).
  - Reschedule the `tick`/watchdog chain whenever discarding a stale stop/pause after recovery so idle auto-stop never dies permanently.
  - Preserve deferred canvas-reload/sync flags across Cubicle pause/resume cycles, and never tighten an existing live-service `is_ready()` marker in a way that restarts healthy active sessions.
  - Fail closed on `/health` probes: timeout, malformed JSON, or missing capability fields (`clients`, covering both browser clients and tunnels) must be treated as *not idle*.
- **Billing `sinceMs` & settlement safety:**
  - Trace timestamp boundaries on every cold-create, pause, resume, and old-box deletion fix: never drop 480s cold-create compute AND never overcharge multi-minute old-box cleanup wait time.
  - When deferring a provider call, verify callers checking `hasStarted()` or equivalent lifecycle booleans still behave accurately.
  - Persist paid billing settlements *before* throwable downstream writes, disable automatic retries (`maxRetries: 0`) on non-idempotent billable POSTs, and isolate ZDR-generated tool outputs from non-ZDR follow-up LLM turns.
- **Canvas daemon & shell scripts:**
  - Hash-deduped `commitFrame` pushers must still emit non-visual status transitions (`booting → ready`).
  - Interactive overlays inside pan/zoom canvases must stop `mousedown`/`mouseup`/`pointerdown`, not just `click`.
  - `timeout <sec>` cannot execute Bash shell functions (e.g., `as_sb`). Verify Playwright Chromium switches don't clobber `--enable-features=CDPScreenshotNewSurface`.
  - Sandbox shell scripts: never use `pkill -f` matching the bootstrap `bash -lc` command, match `sudo`/user permissions on `mktemp` files, bound `curl` with `--retry-max-time`, and use synchronous `systemctl restart` (never `--no-block`) before readiness polling or clearing `*.pending` markers.
  - `disposabl-canvas.ts` / `canvasStudioProxy.ts`: enforce `desiredSize` backpressure on `/api/stream`, close `streamClients` on eviction/abort/failed activation, bound refresh independently of Studio attach's 25s deadline, and compare match scores (`wsScore > boardScore`, not `boardScore === 0`) when switching workspaces.
