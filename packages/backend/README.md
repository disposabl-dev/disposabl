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

An authenticated `apps.create({ name })` reserves the app and schedules setup.
Read `apps.get` for the provider IDs and provisioning status. If setup fails,
`apps.retryProvisioning({ appId })` resumes the same repository and project.

The GitHub App must have administration, contents, workflows, and secrets access
for the connected organization. The backend reads its ID and private key from
`DISPOSABL_GITHUB_APP_ID` and `DISPOSABL_GITHUB_APP_PRIVATE_KEY`. Saved Convex
team connections are opened with `CONNECTIONS_ENCRYPTION_KEY`. To provision in
a managed default organization and team, set `DISPOSABL_GITHUB_OWNER`,
`DISPOSABL_GITHUB_INSTALLATION_ID`, `DISPOSABL_CONVEX_TEAM_ID`, and
`DISPOSABL_CONVEX_ACCESS_TOKEN` on the backend deployment.

The generated private repository receives production and preview deploy keys
scoped to its new Convex project. Its initial push deploys the web app on Linux.
Pull requests opened from branches in the repository deploy to `pr-<number>`.
Fork pull requests run checks without access to either deploy key. On a hosted
Disposabl backend, the workflow reports deployment URLs over GitHub OIDC.
