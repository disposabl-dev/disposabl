# backend

Convex backend for disposabl-one, scaffolded with the bare Convex template:

```sh
npm create convex@latest -t bare
```

## Functions

- `convex/ping.ts` — `ping` query (`api.ping.ping`) returns `"pong"`.

## Development

The first run configures a Convex deployment and writes `.env.local`
(gitignored):

```sh
npm install
npx convex dev
```

Then call the ping function from the CLI:

```sh
npx convex run ping:ping
# "pong"
```

See Convex docs at https://docs.convex.dev/home

## App provisioning

An authenticated `apps.create({ name })` requires the caller's saved GitHub App
installation and Convex team connection. It reserves the app and schedules
setup. Read `apps.get` for provider IDs and status. If setup fails,
`apps.retryProvisioning({ appId })` resumes with the same connected accounts.

Set `DISPOSABL_GITHUB_APP_ID` and `DISPOSABL_GITHUB_APP_PRIVATE_KEY` on the
backend deployment. The installation needs administration, contents, workflows,
and secrets access in the connected organization. Set
`CONNECTIONS_ENCRYPTION_KEY` to the key used to seal that deployment's Convex
connection tokens.

The generated private repository receives production and preview deploy keys
scoped to its new Convex project. Its initial push deploys the web app on Linux.
Pull requests opened from branches in the repository deploy to `pr-<number>`.
Fork pull requests run checks without access to either deploy key. On a hosted
Disposabl backend, the workflow reports deployment URLs over GitHub OIDC.
