import { defineComponent } from "convex/server";
import { fileEnv } from "./config.js";

export default defineComponent("files", { env: fileEnv });
