---
name: disposabl-build-app
description: Scaffold Disposabl Exact projects, run the local or Boat development workflow, and deliver tested builds or pull request previews.
---

# Build a Disposabl app

## Scaffold

Honor explicit platforms and features. Choose both flags before running setup.

| Request with no named platform | Default |
| --- | --- |
| Game or consumer mobile app | `--platforms android,ios` |
| SaaS, dashboard, website, landing page, internal tool, or developer infrastructure | `--platforms web` |

Web is included automatically. Add `api`, `mcp`, `cli`, or `typescript-sdk` only if requested or if the product targets developers. Pick surfaces that serve the named job, such as REST for “an API for build logs.” Add `macos`, `linux`, `windows`, or plugins only on request. The generator adds MCP for an enabled plugin.

| Product needs | Feature flag |
| --- | --- |
| Offline app or game | `--features none` |
| Accounts | `--features authentication` |
| Billing | `--features authentication,payments` |

Use `--features none` for account-free online products too. From the workspace, run `bunx create-disposabl-app@latest <slug> --platforms <platforms> --features <features> </dev/null`.

Disposabl checks GitHub and Convex on the signed-in account before starting Boat. Use the supplied sandbox session. If a connection was revoked, share its provider link and resume the same slug with `--resume` after authorization. Report a failed sandbox session or setup with the error and preserve the resumable workspace.

When setup saves the slug and service origin, commit the scaffold locally. Keep the first push for the tested app. For a requested PR on a new repo with no remote base, seed the intended base with the scaffold, then open the preview PR from the tested branch.

## Build and verify

- Read `disposabl.json` in the generated or existing project. Follow the brief, design, and build phases in [disposabl-studio](../disposabl-studio/SKILL.md).
- Resolve sibling skills against the same upstream URL when this skill was loaded by URL and the local suite is missing.
- In Boat, run `disposabl-preview` from `packages/backend` for an isolated Convex deployment and refreshed preview access. For a local backend, run `CONVEX_AGENT_MODE=anonymous bun run dev`.
- If `generate:platforms` returns `PLATFORM_BREAKING_CHANGE_APPROVAL_REQUIRED` when an exposed `platforms: true` function or its arguments are removed or changed incompatibly, get explicit user confirmation before rerunning with `--accept-breaking`.
- For an offline Contract app with no data sources, retain `apps/apps/app.ts` with `export const grants = '';` and `export function answer(source: never): never { throw new Error(String(source)); }`. Remove unused starter auth wiring and `app.json` env declarations. Replace starter-specific assertions in `app.test.contract` with checks for the implemented flow and retain tests for behavior the app still ships.
- Test the finished changes and complete visual QA on the enabled clients before delivery. In Boat, run web and local tests and use GitHub Actions for native builds. A native runtime check requires running the app on the target host. Record any missing runtime evidence. [Visual QA](../disposabl-visual-qa/SKILL.md)

## Deliver through the requested path

| Request | Action |
| --- | --- |
| Local changes, or no delivery requested | Leave the tested work local. |
| Push or production delivery | Push the tested commit to the requested branch. For an unspecified branch, use the current branch for a push and the repo’s production branch for a production release. |
| PR or preview | Use a worktree and a branch from the intended base. Push the tested branch and open its PR to start preview CI. |

For a pushed candidate, use `gh` to verify CI on its exact commit. From the app directory, use the slug and service origin in `disposabl.json`.

- For production links, run `bun run disposabl --origin <serviceOrigin> apps get --appSlug <appSlug>`.
- For preview links, run `bun run disposabl --origin <serviceOrigin> previews get --previewSlug <appSlug>--pr-<number>`.

Share verified delivery links or the failing CI step.
