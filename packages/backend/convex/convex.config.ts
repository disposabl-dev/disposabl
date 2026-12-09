import { defineApp } from "convex/server";
import staticHosting from "@convex-dev/static-hosting/convex.config";

// The static site owns `/` on the Convex site URL (`https://<deployment>.convex.site`).
// Any future app HTTP routes in `convex/http.ts` are served under `/api`.
const app = defineApp({ httpPrefix: "/api" });
app.use(staticHosting, { httpPrefix: "/" });

export default app;
