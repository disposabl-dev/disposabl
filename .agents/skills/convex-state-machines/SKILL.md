---
name: convex-state-machines
description: Define app lifecycles as native typed state machines in Convex using @convex-dev/state-machines with auto-generated Mermaid diagrams, indexed deadline timers, reactive inspect queries, and ESLint guardrails. Use whenever adding or modifying any multi-stage entity lifecycle (orders, bookings, jobs, tickets, subscriptions, approvals, flows, lobbies, deployments).
---

# Convex State Machines (Native Default)

Every Disposabl app comes with `@convex-dev/state-machines` pre-installed in `packages/backend/convex/convex.config.ts`, wired in `packages/backend/convex/machines.ts`, exposed via `packages/backend/convex/functions.ts`, and enforced by `@convex-dev/state-machines/eslint`.

## When to Use

Use a state machine for any table row that moves through stages over time where allowed actions, valid fields, or timeouts depend on the current stage (e.g. orders, bookings, subscriptions, approvals, builds, tickets, onboarding flows, match lobbies).

Keep simple non-lifecycle tables (user profiles, settings, logs, telemetry, static content) as ordinary Convex tables. If a non-machine table holds a `kind`-tagged field named `state` or `<name>State`, list `"table.field"` in `notMachines` in both `convex/machines.ts` and `eslint.config.mjs`.

## Native Conventions in This Repo

1. **Tagged union schema (`packages/backend/convex/schema.ts`):**
   - Put all stage-specific fields inside a required `state: v.union(v.object({ kind: v.literal("..."), ... }), ...)` field.
   - Avoid `v.optional(...)` beside `state` on a machine table (`machines/no-optional-on-machine-tables`).
   - Add compound indexes for any timer deadline: `.index("by_state_<field>", ["state.kind", "state.<field>"])`.
   - Index `state.kind` when querying by stage.

2. **Machine definition (`defineMachine`):**
   - Define rules (as plain data) + implementation (`callers`, `guards`, `effects`, `jobs`, `links`).
   - Write a plain-sentence `description` on the machine, every state, every transition, and every timer (`bun run diagrams:check` fails on missing descriptions).
   - Register the machine in `packages/backend/convex/machines.ts` inside `defineMachines(schema, [...], { component: components.stateMachines, functions: internal.machines })`.

3. **Guarded builders (`packages/backend/convex/functions.ts`):**
   - Import `mutation`, `internalMutation`, `internalQuery`, and `platform` from `./functions` instead of `./_generated/server`.
   - Never call `ctx.db.insert`, `ctx.db.patch`, `ctx.db.replace`, or `ctx.db.delete` on a machine's state or row directly (`machines/no-direct-state-writes`). Use `machine.create`, `machine.send`, `machine.trySend`, and `machine.purge`.
   - Use `machine.inspect(ctx, id)` in queries so the UI reactively knows which actions are allowed and why blocked ones are disabled.

4. **Timers & Retention (zero polling):**
   - Use `{ at: "deadlineField", after: MS }` when the library owns a fixed deadline on entry, or `{ at: "deadlineField" }` when effects write/reset the deadline (important for stay-put transitions that must refresh the deadline).
   - Never manage per-row `ctx.scheduler.runAt` / `cancel` jobs for state expiration.
   - For high-churn ephemeral tables, periodically prune history (`machines.pruneHistory`) and purge aged terminal rows (`machine.purge`).

5. **Viewer Security (`packages/backend/convex/viewer.ts`):**
   - Viewer functions are registered as `internalQuery` by default (callable only from the Convex Dashboard or `bunx convex run`).
   - Never expose `viewer.defineFunctions()` publicly with a generic "is signed in" check — `listRows`/`findRow` read every machine table and referenced table without per-user filtering. Gate public viewers on a verified admin check.

6. **Diagrams, Verification & Live Migrations:**
   - Run `bun run --cwd packages/backend diagrams` to regenerate `packages/backend/docs/diagrams.md`.
   - `bun run check` runs `generate:platforms`, `diagrams:check`, `bun check --no-script -p convex`, and `bun test` (`convex-test` + `@convex-dev/state-machines/test`).
   - `bun run lint` runs `generate:platforms`, `diagrams:check`, `bun check --no-script -p convex`, and `bun lint` (including `@convex-dev/state-machines/eslint`).
   - For existing production tables, use widen -> backfill -> narrow (and call `machines.wakeTimerLoop` after writing deadlines).
