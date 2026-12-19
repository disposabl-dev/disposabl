import { defineComponent } from "convex/server";
import { publishingEnv } from "./schema.js";

export default defineComponent("publishing", { env: publishingEnv });
