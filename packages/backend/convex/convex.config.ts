import { defineApp } from "convex/server";
import staticHosting from "@convex-dev/static-hosting/convex.config";

// The web app owns `/` on the Convex site URL (`https://<deployment>.convex.site`).
// A second static-hosting instance at `/ota/` serves published One OTA update
// bundles (`/ota/<platform>/<runtimeVersion>/manifest.json` + assets),
// independently of web deploys. No custom schema or HTTP handlers needed:
// each component instance keeps its own file manifest in its own storage.
const app = defineApp({ httpPrefix: "/api" });
app.use(staticHosting, { httpPrefix: "/" });
app.use(staticHosting, { name: "otaHosting", httpPrefix: "/ota/" });

export default app;
