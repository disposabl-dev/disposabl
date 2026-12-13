import { defineApp } from "convex/server";
import auth from "@convex-dev/auth/convex.config.js";
import authPassword from "@convex-dev/auth/components/password/convex.config.js";
import authUsername from "@convex-dev/auth/components/username/convex.config.js";
import files from "@disposabl/kit/server/files/convex.config.js";
import { fileEnv } from "@disposabl/kit/server/files/schema.js";

const app = defineApp({ env: fileEnv });

app.use(auth);
app.use(authPassword);
app.use(authUsername);

const keys = Object.keys(fileEnv) as (keyof typeof fileEnv)[];
app.use(files, { env: Object.fromEntries(keys.map((key) => [key, app.env[key]])) });

export default app;
