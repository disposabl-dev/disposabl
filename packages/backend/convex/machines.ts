import { defineMachines, type Machines } from "@convex-dev/state-machines";
import { createDesktopRequestMachine } from "@disposabl/kit/server/auth/desktop";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { agentThread } from "./agent/machine";
import { connectionFlow } from "./connections/machine";
import { deployment } from "./deployments/machine";
import { appDomain } from "./domains/machine";
import { preview } from "./previews/machine";
import schema from "./schema";

export const desktopRequest = createDesktopRequestMachine();
export { agentThread, appDomain, connectionFlow, deployment, preview };

export const machines: Machines<typeof schema> = defineMachines(
  schema,
  [desktopRequest, connectionFlow, agentThread, preview, deployment, appDomain],
  {
    component: components.stateMachines,
    functions: internal.machines,
  },
);

export const {
  deliverEvent,
  findDueTimers,
  deliverDueTimers,
  listFailingTimers,
  retryFailingTimers,
  wakeTimerLoop,
  pruneHistory,
} = machines.defineFunctions();

export const pruneOldHistory = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number(), more: v.boolean() }),
  handler: async (ctx): Promise<{ deleted: number; more: boolean }> => {
    const res = await ctx.runMutation(internal.machines.pruneHistory, {
      before: Date.now() - 30 * 24 * 60 * 60 * 1000,
    });
    if (res.more) await ctx.scheduler.runAfter(0, internal.machines.pruneOldHistory, {});
    return res;
  },
});
