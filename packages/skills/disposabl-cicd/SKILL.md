---
name: disposabl-cicd
description: Concise CI/CD guide for Disposabl apps across local development, automatic GitHub Actions PR/preview environments, and production main releases across web, API/MCP, mobile, desktop, CLI, SDK, and agent plugins.
---

# Disposabl CI/CD — Local, Preview (PR), and Production

**PR and preview are interchangeable.** Any exploratory change, bug fix, or preview request belongs on a branch in an isolated git worktree and a same-repository pull request — never directly on `main`. GitHub Actions manages building, deploying, and syncing URLs and build statuses to Disposabl's database automatically with no manual involvement.

## 1. Environments at a Glance

| Environment | Trigger | How it runs | Database & status sync |
| --- | --- | --- | --- |
| **Local** | Dev / fast verification | `bun run dev`, `./exact.mjs contract build`, `./exact.mjs test web`, `bun run typecheck` | Local backend only (`.env.local`); does not publish to Disposabl |
| **Preview / PR** | Same-repo pull request | GitHub Actions (`deploy.yml`) builds & deploys enabled **Web, API, and MCP** automatically | Automatic — GitHub Actions reports live status and URLs under `<appSlug>-<branchSlug>-<number>` to Disposabl's `previews` table via GitHub OIDC (no manual `disposabl previews create` needed) |
| **Production (`main`)** | Push or merge to `main` | GitHub Actions (`deploy.yml`) deploys **Web, API, MCP**, builds enabled **native** apps, and publishes **agent plugins** | Automatic — GitHub Actions updates Disposabl's production records via `DISPOSABL_PUBLISH_KEY` |

## 2. Preview / PR Workflow (Default for Exploration & Fixes)

1. **Create an isolated worktree & branch** from `origin/main` (e.g. `preview/<topic>` or `fix/<topic>`) so `main` stays untouched.
2. **Keep local checks fast**: run lightweight checks (`./exact.mjs contract build app.contract`, `./exact.mjs test web`, `bun run typecheck`) when Exact is already installed locally. Do **not** block a preview on a cold local `disposabl build web` or native build — GitHub Actions builds and deploys the preview automatically.
3. **Push and open a same-repo PR** (draft or ready). Every push to that PR branch automatically rebuilds, redeploys, and updates the preview record in Disposabl.
4. **Read the live preview URL** from Disposabl once CI completes:
   - CLI: `disposabl previews get --previewSlug <appSlug>-<branchSlug>-<number>` (or `disposabl previews list --appSlug <appSlug> --paginationOpts '{"cursor":null,"numItems":20}'`)
   - MCP: `previews_internal_get` / `previews_internal_list`
   - Example slug for `preview/mode-toggle` on Disposabl PR #29 is `disposabl-preview-mode-toggle-29`. Use the returned `platforms.*.url` for live links.
   - Fork and Dependabot PRs run build-only checks.
5. **Exercise the deployed behavior** with [disposabl-verify-preview](../disposabl-verify-preview/SKILL.md). Run the same scenario on the base and current preview where possible and attach the evidence to the PR.

## 3. Production (`main`) Workflow

Merge the verified PR into `main` (or push directly only when explicitly shipping to production). GitHub Actions automatically:
1. Runs `generate:platforms`, deploys the production backend, builds and uploads static web hosting, and updates Disposabl's production `web`, `api`, and `mcp` URLs.
2. Builds enabled native installers (with dedicated fallback runners when fast repack is not enough) and publishes agent plugins to `agent-plugins` + GitHub Releases, syncing every platform status and download URL to Disposabl's database automatically.

## 4. Platform Matrix

| Platform | Local | Preview / PR | Production (`main`) |
| --- | --- | --- | --- |
| **Web** | `bun run dev` / `./exact.mjs test web` | Auto-deployed at the returned `platforms.web.url` | Auto-deployed to production origin |
| **API & MCP** | Local backend HTTP origin | Auto-deployed at preview `/openapi.json` and `/mcp` | Auto-deployed at production `/openapi.json` and `/mcp` |
| **Android** | `./exact.mjs android --write-locks --no-install` (when native deps change) | Skipped (fast PR previews) | Auto-built APK & published to AppDrop / GitHub Release |
| **iOS (TestFlight)** | Local simulator / `verify ios` when available | Skipped | Auto-built IPA on macOS runner & uploaded to TestFlight when Apple is connected |
| **macOS / Windows / Linux** | Optional local smoke build when native modules change | Skipped | Auto-built installers & notarized macOS archive published automatically |
| **CLI / SDK / Agent Plugins** | `bun packages/disposabl-kit/server/plugins-build.mjs --check` | Built & validated in CI | Published to `agent-plugins` branch & GitHub Releases, synced to Disposabl |
