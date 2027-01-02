import aiBudget from "@convex-dev/ai-budget/convex.config.js";
import boat from "@boatdev/convex/convex.config.js";
import auth from "@convex-dev/auth/convex.config.js";
import password from "@convex-dev/auth/components/password/convex.config.js";
import email from "@convex-dev/auth/components/email/convex.config.js";
import username from "@convex-dev/auth/components/username/convex.config.js";
import google from "@convex-dev/auth/components/google/convex.config.js";
import apple from "@convex-dev/auth/components/apple/convex.config.js";
import resend from "@convex-dev/resend/convex.config.js";
import posthog from "@posthog/convex/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";
import mcp from "@convex-dev/mcp/convex.config.js";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";
import stateMachines from "@convex-dev/state-machines/convex.config.js";
import staticHosting from "@convex-dev/static-hosting/convex.config.js";
import workpool from "@convex-dev/workpool/convex.config.js";
import { authEnv, installAuth } from "@disposabl/kit/server/auth/install";
import { feedbackEnv } from "@disposabl/kit/server/feedback";
import { paymentEnv } from "@disposabl/kit/server/payments/config";
import files from "@disposabl/kit/server/files/convex.config.js";
import { fileEnv } from "@disposabl/kit/server/files/schema.js";
import agent from "./components/agent/convex.config.js";

const opt = v.optional(v.string());
const app = defineApp({
  env: {
    ...fileEnv,
    ...authEnv,
    ...feedbackEnv,
    ...paymentEnv,
    OPENROUTER_API_KEY: v.string(),
    PARALLEL_API_KEY: opt,
    // Legacy Boat component requires a string env var until Boat is fully removed.
    BOAT_API_KEY: v.string(),
    BOAT_WEBHOOK_SECRET: opt,
    // Environment mode ("development" on dev/Canvas deployments)
    DISPOSABL_ENV: opt,
    // Provider switch: "boat" (legacy default) | "cubicle"
    DISPOSABL_SANDBOX_PROVIDER: opt,
    DISPOSABL_SANDBOX_SNAPSHOT: opt,
    CUBICLE_API_KEY: opt,
    CUBICLE_API_URL: opt,
    CUBICLE_ORG: opt,
    CUBICLE_SNAPSHOT_ID: opt,
    CUBICLE_SANDBOX_SIZE: opt,
    CUBICLE_BASE_IMAGE: opt,
    CUBICLE_SSH_PRIVATE_KEY: opt,
    GITHUB_CLIENT_ID: opt,
    GITHUB_CLIENT_SECRET: opt,
    GITHUB_APP_PRIVATE_KEY: opt,
    GITHUB_WEBHOOK_SECRET: opt,
    CONVEX_OAUTH_CLIENT_ID: opt,
    CONVEX_OAUTH_CLIENT_SECRET: opt,
    CONNECTIONS_ENCRYPTION_KEY: opt,
    PEACH_API_KEY: opt,
    CLOUDFLARE_OAUTH_CLIENT_ID: opt,
    CLOUDFLARE_OAUTH_CLIENT_SECRET: opt,
    CLOUDFLARE_API_TOKEN: opt,
    CLOUDFLARE_ACCOUNT_ID: opt,
    GOOGLE_CLOUD_OAUTH_CLIENT_ID: opt,
    GOOGLE_CLOUD_OAUTH_CLIENT_SECRET: opt,
    POSTHOG_OAUTH_CLIENT_ID: opt,
    POSTHOG_OAUTH_CLIENT_SECRET: opt,
    POSTHOG_CIMD_VERIFICATION_TOKEN: opt,
    POSTHOG_PROJECT_TOKEN: opt,
    POSTHOG_HOST: opt,
    POSTHOG_PERSONAL_API_KEY: opt,
    POSTHOG_FLAGS_POLLING_INTERVAL_SECONDS: opt,
    POSTHOG_DISABLE_LOCAL_EVALUATION: opt,
    POSTHOG_DISABLED: opt,
    CONVEX_PREVIEW_NAME: opt,
    RESEND_WEBHOOK_SECRET: opt,
    RESEND_INBOUND_DOMAIN: opt,
  },
});
installAuth(app, { auth, password, email, resend, username, google, apple });
app.use(agent);
app.use(aiBudget);
app.use(boat, {
  httpPrefix: "/boat/",
  env: { BOAT_API_KEY: app.env.BOAT_API_KEY, BOAT_WEBHOOK_SECRET: app.env.BOAT_WEBHOOK_SECRET },
});
app.use(mcp);
app.use(rateLimiter);
app.use(stateMachines);
app.use(workpool, { name: "appProvisioning" });
app.use(staticHosting);
app.use(staticHosting, { name: "macosHosting", httpPrefix: "/updates/macos/" });
app.use(staticHosting, { name: "otaHosting", httpPrefix: "/ota/" });
app.use(files, {
  env: Object.fromEntries(
    (Object.keys(fileEnv) as (keyof typeof fileEnv)[]).map((k) => [k, app.env[k]]),
  ),
});
app.use(posthog, {
  env: {
    POSTHOG_PROJECT_TOKEN: app.env.POSTHOG_PROJECT_TOKEN,
    POSTHOG_HOST: app.env.POSTHOG_HOST,
    POSTHOG_PERSONAL_API_KEY: app.env.POSTHOG_PERSONAL_API_KEY,
    POSTHOG_FLAGS_POLLING_INTERVAL_SECONDS: app.env.POSTHOG_FLAGS_POLLING_INTERVAL_SECONDS,
    POSTHOG_DISABLE_LOCAL_EVALUATION: app.env.POSTHOG_DISABLE_LOCAL_EVALUATION,
  },
});

export default app;
