import { defineApp } from "convex/server";
import auth from "@convex-dev/auth/convex.config.js";
import authPassword from "@convex-dev/auth/components/password/convex.config.js";
import authUsername from "@convex-dev/auth/components/username/convex.config.js";
import files from "./components/files/convex.config.js";
import { fileEnv } from "./components/files/config.js";

const app = defineApp({ env: fileEnv });

app.use(auth);
app.use(authPassword);
app.use(authUsername);
app.use(files, {
  env: {
    B2_BUCKET: app.env.B2_BUCKET,
    B2_ENDPOINT: app.env.B2_ENDPOINT,
    B2_ACCESS_KEY_ID: app.env.B2_ACCESS_KEY_ID,
    B2_SECRET_ACCESS_KEY: app.env.B2_SECRET_ACCESS_KEY,
    R2_BUCKET: app.env.R2_BUCKET,
    R2_ENDPOINT: app.env.R2_ENDPOINT,
    R2_ACCESS_KEY_ID: app.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: app.env.R2_SECRET_ACCESS_KEY,
  },
});

export default app;
