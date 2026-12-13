import { defineApp } from "convex/server";
import { v } from "convex/values";
import auth from "@convex-dev/auth/convex.config.js";
import authPassword from "@convex-dev/auth/components/password/convex.config.js";
import authUsername from "@convex-dev/auth/components/username/convex.config.js";

const app = defineApp({
  env: {
    B2_BUCKET: v.optional(v.string()),
    B2_ENDPOINT: v.optional(v.string()),
    B2_ACCESS_KEY_ID: v.optional(v.string()),
    B2_SECRET_ACCESS_KEY: v.optional(v.string()),
    R2_BUCKET: v.optional(v.string()),
    R2_ENDPOINT: v.optional(v.string()),
    R2_ACCESS_KEY_ID: v.optional(v.string()),
    R2_SECRET_ACCESS_KEY: v.optional(v.string()),
  },
});

app.use(auth);
app.use(authPassword);
app.use(authUsername);

export default app;
