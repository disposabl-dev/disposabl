import r2 from "@convex-dev/r2/convex.config";
import mcp from "@convex-dev/mcp/convex.config";

import { defineApp } from "convex/server";
import { v } from "convex/values";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import agent from "@convex-dev/agent/convex.config";
import auth from "@convex-dev/auth/convex.config.js";
import password from "@convex-dev/auth/components/password/convex.config.js";
import username from "@convex-dev/auth/components/username/convex.config.js";
import workflow from "@convex-dev/workflow/convex.config.js";
import aiBudget from "@convex-dev/ai-budget/convex.config";
import boat from "@boatdev/convex/convex.config.js";

const app = defineApp({
  httpPrefix: "/api",
  env: {
    EMBER_MODEL_ID: v.optional(v.string()),
    BOAT_API_KEY: v.string(),
    DISPOSABL_GITHUB_APP_ID: v.optional(v.string()),
    DISPOSABL_GITHUB_APP_PRIVATE_KEY: v.optional(v.string()),
    CONNECTIONS_ENCRYPTION_KEY: v.optional(v.string()),
    GITHUB_ARTIFACT_PREVIEW_REF: v.optional(v.string()),
    R2_BUCKET: v.optional(v.string()),
    R2_ENDPOINT: v.optional(v.string()),
    R2_ACCESS_KEY_ID: v.optional(v.string()),
    R2_SECRET_ACCESS_KEY: v.optional(v.string()),
  },
});
app.use(staticHosting, { httpPrefix: "/" });
app.use(staticHosting, { name: "otaHosting", httpPrefix: "/ota/" });
app.use(agent);
app.use(auth);
app.use(mcp);
app.use(r2, { env: {
  R2_BUCKET: app.env.R2_BUCKET,
  R2_ENDPOINT: app.env.R2_ENDPOINT,
  R2_ACCESS_KEY_ID: app.env.R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY: app.env.R2_SECRET_ACCESS_KEY,
} });

app.use(password);
app.use(username);
app.use(workflow);
app.use(aiBudget);
app.use(boat, { env: { BOAT_API_KEY: app.env.BOAT_API_KEY } });

export default app;
