# Convex backend

Run `bun install` at the repository root. From `packages/backend`, run the
following command to select a development deployment and refresh `convex/_generated/`.

```sh
bunx convex dev --once
```

Commit the generated files and keep `.env.local` private. To check the backend
without creating an account, run the auth query. It should return `false`.

```sh
bunx convex run auth:isAuthenticated '{}'
```
