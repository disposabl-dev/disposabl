# disposabl-one

## Structure

- `apps/web` — empty Vite + React + TypeScript app, scaffolded with
  `npm create vite@latest web -- --template react-ts`.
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

App:

```sh
cd apps/web
npm install
npm run dev
```
