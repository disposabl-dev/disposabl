import agent from "@convex-dev/agent/convex.config.js";
import stateMachines from "@convex-dev/state-machines/convex.config.js";
import workflow from "@convex-dev/workflow/convex.config.js";
import { defineComponent } from "convex/server";

const component = defineComponent("agent");
component.use(agent);
component.use(workflow);
component.use(stateMachines);

export default component;
