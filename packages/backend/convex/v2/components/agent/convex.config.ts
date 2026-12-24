import agent from "@convex-dev/agent/convex.config.js";
import { defineComponent } from "convex/server";

const component = defineComponent("agent");
component.use(agent);

export default component;
