import agent from "@convex-dev/agent/convex.config.js";
import aiBudget from "@convex-dev/ai-budget/convex.config.js";
import boat from "@boatdev/convex/convex.config.js";
import auth from "@convex-dev/auth/convex.config.js";
import password from "@convex-dev/auth/components/password/convex.config.js";
import email from "@convex-dev/auth/components/email/convex.config.js";
import username from "@convex-dev/auth/components/username/convex.config.js";
import google from "@convex-dev/auth/components/google/convex.config.js";
import apple from "@convex-dev/auth/components/apple/convex.config.js";
import resend from "@convex-dev/resend/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";
import mcp from "@convex-dev/mcp/convex.config.js";
import stateMachines from "@convex-dev/state-machines/convex.config.js";
import staticHosting from "@convex-dev/static-hosting/convex.config.js";
import workflow from "@convex-dev/workflow/convex.config.js";
import { authEnv, installAuth } from "@disposabl/kit/server/auth/install";
import { feedbackEnv } from "@disposabl/kit/server/feedback";
import { paymentEnv } from "@disposabl/kit/server/payments/config";
import files from "@disposabl/kit/server/files/convex.config.js";
import { fileEnv } from "@disposabl/kit/server/files/schema.js";
import publishing from "./components/publishing/convex.config.js";
import { publishingEnv } from "./components/publishing/schema.js";
import agentV2 from "./v2/components/agent/convex.config.js";
import { agentV2Env } from "./v2/components/agent/schema.js";

const opt = v.optional(v.string());
const app = defineApp({
  env: {
    ...fileEnv, ...authEnv, ...feedbackEnv, ...paymentEnv, ...publishingEnv, ...agentV2Env,
    // Legacy Boat component requires a string env var until Boat is fully removed.
    BOAT_API_KEY: v.string(), BOAT_WEBHOOK_SECRET: opt,
    // Provider switch: "boat" (legacy default) | "cubicle"
    DISPOSABL_SANDBOX_PROVIDER: opt,
    CUBICLE_API_KEY: opt, CUBICLE_API_URL: opt, CUBICLE_ORG: opt,
    CUBICLE_SNAPSHOT_ID: opt, CUBICLE_SANDBOX_SIZE: opt, CUBICLE_BASE_IMAGE: opt,
    CUBICLE_SSH_PRIVATE_KEY: opt,
    GITHUB_CLIENT_ID: opt, GITHUB_CLIENT_SECRET: opt, GITHUB_APP_PRIVATE_KEY: opt, GITHUB_WEBHOOK_SECRET: opt,
    CONVEX_OAUTH_CLIENT_ID: opt, CONVEX_OAUTH_CLIENT_SECRET: opt, CONNECTIONS_ENCRYPTION_KEY: opt, REVYL_API_KEY: opt, PEACH_API_KEY: opt,
    PUBLISHING_WEBHOOK_ORIGIN: opt,
  },
});
installAuth(app, { auth, password, email, resend, username, google, apple });
app.use(agent);
app.use(agentV2, {
  name: "agentV2",
  env: {
    AGENT_PROVIDER: app.env.AGENT_PROVIDER,
    AGENT_MODEL: app.env.AGENT_MODEL,
    OPENROUTER_API_KEY: app.env.OPENROUTER_API_KEY,
    OPENROUTER_BASE_URL: app.env.OPENROUTER_BASE_URL,
  },
});
app.use(aiBudget);
app.use(boat, {
  httpPrefix: "/boat/",
  env: { BOAT_API_KEY: app.env.BOAT_API_KEY, BOAT_WEBHOOK_SECRET: app.env.BOAT_WEBHOOK_SECRET },
});
app.use(workflow);
app.use(mcp);
app.use(stateMachines);
app.use(staticHosting);
app.use(staticHosting, { name: "macosHosting", httpPrefix: "/updates/macos/" });
app.use(staticHosting, { name: "otaHosting", httpPrefix: "/ota/" });
app.use(files, { env: Object.fromEntries((Object.keys(fileEnv) as (keyof typeof fileEnv)[]).map((k) => [k, app.env[k]])) });
app.use(publishing, {
  httpPrefix: "/publishing/",
  env: {
    RESEND_API_KEY: app.env.RESEND_API_KEY,
    RESEND_WEBHOOK_SECRET: app.env.RESEND_WEBHOOK_SECRET,
    RESEND_INBOUND_DOMAIN: app.env.RESEND_INBOUND_DOMAIN,
  },
});

export default app;
