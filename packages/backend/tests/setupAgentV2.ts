import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import budget from "@convex-dev/ai-budget/test";
import agent from "@convex-dev/agent/test";
import workflow from "@convex-dev/workflow/test";
import { register } from "@convex-dev/state-machines/test";
import schema from "../convex/schema";
import agentSchema from "../convex/v2/components/agent/schema";
const root = import.meta.glob([
  "../convex/**/*.{js,ts}",
  "!../convex/v2/components/**",
  "!../convex/components/**",
]);
const local = import.meta.glob("../convex/v2/components/agent/**/*.ts");
export async function setup() {
  const t = convexTest(schema, root);
  register(t);
  t.registerComponent("agentV2", agentSchema, local);
  register(t, "agentV2/stateMachines");
  agent.register(t, "agentV2/agent");
  workflow.register(t, "agentV2/workflow");
  budget.register(t, "aiBudget");
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: (_, args) => ({ userId: args.sessionId }),
      }),
    }),
  });
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  return { t, userId, client: t.withIdentity({ subject: userId }) };
}
