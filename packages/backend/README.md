# backend

Convex backend for disposabl-one, scaffolded with the bare Convex template:

```sh
bunx create-convex@latest -t bare
```

## Functions

- `convex/ping.ts` — `ping` query (`api.ping.ping`) returns `"pong"`.

## Static hosting + deploy

`convex/convex.config.ts` registers the
[`@convex-dev/static-hosting`](https://github.com/convex/static-hosting)
component at the root of the Convex site URL, so the exported One app
(`apps/app/dist/static`, from `one export`) is served from
`https://<deployment>.convex.site` alongside this backend:

```sh
bun run deploy
# = bunx @convex-dev/static-hosting deploy \
#     --dist ../../apps/app/dist/static \
#     --build-command "cd ../../apps/app && one export"
```

CI runs `one check`/`one test`, then `bun run deploy` (which runs
`one export` via `--build-command`).

Upstream static-hosting 0.2.2 always uses `convex run --prod`, which
cannot authorize preview deployments claimed with a project preview
deploy key ([convex/static-hosting#38](https://github.com/convex/static-hosting/issues/38)).
`patches/@convex-dev+static-hosting+0.2.2.patch` (applied by the
`postinstall` script via `patch-package`) forwards the Convex CLI's
supported `--preview-name` selection when `CONVEX_DEPLOY_KEY` is a preview
key (`preview:<team>:<project>|...`), taking the name from
`CONVEX_PREVIEW_NAME` or the CI branch (`GITHUB_HEAD_REF`). Production
keys keep the existing `--prod` behaviour unchanged. Remove the patch
(and the `postinstall` script) once upstream ships preview support.

## Development

The first run configures a Convex deployment and writes `.env.local`
(gitignored):

```sh
bun install
bunx convex dev
```

Then call the ping function from the CLI:

```sh
bunx convex run ping:ping
# "pong"
```

See Convex docs at https://docs.convex.dev/home
