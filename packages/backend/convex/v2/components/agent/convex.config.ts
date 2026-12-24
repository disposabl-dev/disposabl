import agent from "@convex-dev/agent/convex.config.js";
import workflow from "@convex-dev/workflow/convex.config.js";
import { defineComponent } from "convex/server";
import { agentV2Env } from "./schema.js";

const component = defineComponent("agent", { env: agentV2Env });
component.use(agent);
component.use(workflow);

export default component;
