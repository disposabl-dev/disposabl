# Convex functions

Write your Convex functions in this directory.
See https://docs.convex.dev/functions for more.

```ts
// convex/ping.ts
import { query } from "./_generated/server";

export const ping = query({
  args: {},
  handler: async () => {
    return "pong";
  },
});
```

Use the Convex CLI to push your functions to a deployment. See everything
the Convex CLI can do by running `bunx convex -h` in this package directory.
To learn more, launch the docs with `bunx convex docs`.
