import { type AppDefinition } from "convex/server";
import { v } from "convex/values";
import type auth from "@convex-dev/auth/convex.config.js";
import type password from "@convex-dev/auth/components/password/convex.config.js";
import type email from "@convex-dev/auth/components/email/convex.config.js";
import type username from "@convex-dev/auth/components/username/convex.config.js";
import type google from "@convex-dev/auth/components/google/convex.config.js";
import type apple from "@convex-dev/auth/components/apple/convex.config.js";
import type resend from "@convex-dev/resend/convex.config.js";

const optional = v.optional(v.string());
export const authEnv = {
  AUTH_GOOGLE_CLIENT_ID: optional,
  AUTH_GOOGLE_CLIENT_SECRET: optional,
  AUTH_APPLE_CLIENT_ID: optional,
  AUTH_APPLE_TEAM_ID: optional,
  AUTH_APPLE_KEY_ID: optional,
  AUTH_APPLE_PRIVATE_KEY: optional,
  RESEND_API_KEY: optional,
  AUTH_EMAIL_FROM: optional,
};

export function installAuth(
  app: AppDefinition<typeof authEnv>,
  components: {
    auth: typeof auth;
    password: typeof password;
    email: typeof email;
    resend: typeof resend;
    username?: typeof username;
    google: typeof google;
    apple: typeof apple;
  },
) {
  app.use(components.auth);
  app.use(components.password);
  app.use(components.email);
  app.use(components.resend);
  if (components.username) {
    app.use(components.username);
  }
  app.use(components.google, {
    httpPrefix: "/oauth/google",
    env: {
      CLIENT_ID: app.env.AUTH_GOOGLE_CLIENT_ID,
      CLIENT_SECRET: app.env.AUTH_GOOGLE_CLIENT_SECRET,
    },
  });
  app.use(components.apple, {
    httpPrefix: "/oauth/apple",
    env: {
      CLIENT_ID: app.env.AUTH_APPLE_CLIENT_ID,
      TEAM_ID: app.env.AUTH_APPLE_TEAM_ID,
      KEY_ID: app.env.AUTH_APPLE_KEY_ID,
      PRIVATE_KEY: app.env.AUTH_APPLE_PRIVATE_KEY,
    },
  });
}
