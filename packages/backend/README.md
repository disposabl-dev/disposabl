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
