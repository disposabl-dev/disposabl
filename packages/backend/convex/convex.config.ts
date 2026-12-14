import agent from "@convex-dev/agent/convex.config.js";
import boat from "@boatdev/convex/convex.config.js";
import auth from "@convex-dev/auth/convex.config.js";
import password from "@convex-dev/auth/components/password/convex.config.js";
import username from "@convex-dev/auth/components/username/convex.config.js";
import google from "@convex-dev/auth/components/google/convex.config.js";
import apple from "@convex-dev/auth/components/apple/convex.config.js";

import { defineApp } from "convex/server";
import { v } from "convex/values";
import mcp from "@convex-dev/mcp/convex.config.js";
import staticHosting from "@convex-dev/static-hosting/convex.config.js";
import workflow from "@convex-dev/workflow/convex.config.js";
import { authEnv, installAuth } from "@disposabl/kit/server/auth/install";
import { feedbackEnv } from "@disposabl/kit/server/feedback";
import files from "@disposabl/kit/server/files/convex.config.js";
import { fileEnv } from "@disposabl/kit/server/files/schema.js";

const app = defineApp({
  env: {
    ...fileEnv,
    ...authEnv,
    ...feedbackEnv,
    BOAT_API_KEY: v.string(),
    GITHUB_CLIENT_ID: v.optional(v.string()),
    GITHUB_CLIENT_SECRET: v.optional(v.string()),
    GITHUB_APP_PRIVATE_KEY: v.optional(v.string()),
    GITHUB_WEBHOOK_SECRET: v.optional(v.string()),
    CONVEX_OAUTH_CLIENT_ID: v.optional(v.string()),
    CONVEX_OAUTH_CLIENT_SECRET: v.optional(v.string()),
    CONNECTIONS_ENCRYPTION_KEY: v.optional(v.string()),
  },
});
installAuth(app, { auth, password, username, google, apple });
app.use(agent);
app.use(boat, { env: { BOAT_API_KEY: app.env.BOAT_API_KEY } });
app.use(workflow);
app.use(mcp);
app.use(staticHosting);
app.use(staticHosting, { name: "macosHosting", httpPrefix: "/updates/macos/" });
app.use(staticHosting, { name: "otaHosting", httpPrefix: "/ota/" });

const keys = Object.keys(fileEnv) as (keyof typeof fileEnv)[];
app.use(files, { env: Object.fromEntries(keys.map((key) => [key, app.env[key]])) });

export default app;
