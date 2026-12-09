# disposabl-one

## Structure

- `apps/app` — One framework app (React, HTML and CSS in one set of files
  for web and native), scaffolded with `one create app`. Entry point is
  `routes/index.tsx` (`components/Home.tsx`); see `apps/app/AGENTS.md` and
  `apps/app/.one/docs/`.
- `packages/backend` — empty Convex project, scaffolded with
  `npm create convex@latest -t bare`. The template `myFunctions` boilerplate
  was removed; `packages/backend/convex/ping.ts` defines a `ping` query that
  returns `"pong"`.

## Development

Backend (first run configures a Convex deployment):

```sh
cd packages/backend
npm install
npx convex dev
npx convex run ping:ping
```

App (One is a standalone binary — no `package.json` / `npm install`):

```sh
cd apps/app
one dev
one check
one test
```
