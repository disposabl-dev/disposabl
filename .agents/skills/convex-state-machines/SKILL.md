---
name: convex-state-machines
description: Define app lifecycles as native typed state machines in Convex using @convex-dev/state-machines with auto-generated Mermaid diagrams, indexed deadline timers, reactive inspect queries, and ESLint guardrails. Use whenever adding or modifying any multi-stage entity lifecycle (orders, bookings, jobs, tickets, subscriptions, approvals, flows, lobbies, deployments).
---

# Convex State Machines (Native Default)

Every Disposabl app comes with `@convex-dev/state-machines` pre-installed in `packages/backend/convex/convex.config.ts`, wired in `packages/backend/convex/machines.ts`, exposed via `packages/backend/convex/functions.ts`, and enforced by `@convex-dev/state-machines/eslint`.

## When to Use

Use a state machine for any table row that moves through stages over time where allowed actions, valid fields, or timeouts depend on the current stage (e.g. orders, bookings, subscriptions, approvals, builds, tickets, onboarding flows, match lobbies).

Keep simple non-lifecycle tables (user profiles, settings, logs, telemetry, static content) as ordinary Convex tables.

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

4. **Timers (zero polling):**
   - Use `{ at: "deadlineField", after: MS }` (library writes the deadline on entering the state) or `{ at: "deadlineField" }` (effect writes/preserves the deadline).
   - Never manage per-row `ctx.scheduler.runAt` / `cancel` jobs for state expiration.

5. **Diagrams & verification:**
   - Run `bun run --cwd packages/backend diagrams` to regenerate `packages/backend/docs/diagrams.md`.
   - Run `bun run check` and `bun run lint` — both verify `diagrams:check`, TypeScript, ESLint state machine rules, and `vitest` (`convex-test` + `@convex-dev/state-machines/test`).
