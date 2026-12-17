<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

`node_modules/convex/docs/index.md` lists every page.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->

## Native State Machines

This backend uses `@convex-dev/state-machines` natively across all lifecycle tables (`desktopRequests`, `connectionFlows`, `agentThreads`, `previews`, and `deployments`), registered in `convex/machines.ts` and exposed through guarded builders in `convex/functions.ts`.
- Run `bun run diagrams` after changing machine rules so `docs/diagrams.md` stays in sync (`diagrams:check` runs in `lint` and `check`).
- Read `.agents/skills/convex-state-machines/SKILL.md` for conventions and `convex-test` testing patterns.
