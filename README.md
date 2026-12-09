# disposabl-one

## Structure

- `apps/app` — One framework app (React, HTML and CSS in one set of files
  for web and native), scaffolded with `one create app`. Entry point is
  `routes/index.tsx` (`components/Home.tsx`); see `apps/app/AGENTS.md` and
  `apps/app/.one/docs/`.
- `packages/backend` — empty Convex project, scaffolded with
  `bunx create-convex@latest -t bare`. The template `myFunctions` boilerplate
  was removed; `packages/backend/convex/ping.ts` defines a `ping` query that
  returns `"pong"`.

## Development

Backend (bun everywhere — first run against a fresh checkout selects the
project and writes `.env.local`, gitignored):

```sh
cd packages/backend
bun install
bunx convex dev
bunx convex run ping:ping
```

App (One is a standalone binary — no `package.json` to install):

```sh
cd apps/app
one dev
one check
one test
one export # static build -> apps/app/dist/static
```

## Deployment

The One static build is hosted by Convex itself, via the
[`@convex-dev/static-hosting`](https://github.com/convex/static-hosting)
component registered in `packages/backend/convex/convex.config.ts`
(`https://<deployment>.convex.site`).

GitHub Actions (`.github/workflows/deploy.yml`) deploys on every pull
request and on pushes to `main`, using a simple branch check:

- `main` → `CONVEX_DEPLOY_KEY` secret (production key) → production deployment
- any other branch → `CONVEX_DEPLOY_KEY_PREVIEW` secret (preview key) →
  preview deployment named after the branch (`preview/<branch>`)

Each run does `one check`, `one test`, `one export`, backend lint, then
`bun run deploy` in `packages/backend` (Convex backend + static upload),
and smoke-tests `ping:ping`. The deployed site URL is in the workflow run
summary.

Note: upstream `@convex-dev/static-hosting@0.2.2` always probes/uploads
with `convex run --prod`, which cannot authorize preview deployments
claimed with a preview key
([convex/static-hosting#38](https://github.com/convex/static-hosting/issues/38)).
The Convex CLI itself already supports selecting previews
(`convex run --preview-name <branch>`), so `packages/backend/patches/`
contains a small `patch-package` patch that forwards `--preview-name`
(instead of `--prod`) when a preview deploy key is in use. It is applied
automatically by the backend `postinstall` script — including in CI.
