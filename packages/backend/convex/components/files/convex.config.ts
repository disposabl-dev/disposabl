import { defineComponent } from "convex/server";
import { fileEnv } from "./schema.js";

export default defineComponent("files", { env: fileEnv });
