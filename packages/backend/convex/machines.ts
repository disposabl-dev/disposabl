import { defineMachines, type Machines } from "@convex-dev/state-machines";
import { createDesktopRequestMachine } from "@disposabl/kit/server/auth/desktop";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { deployment } from "./deployments/machine";
import { preview } from "./previews/machine";
import schema from "./schema";
import { v2App } from "./v2/apps/machine";
import { v2ConnectionFlow } from "./v2/connections/machine";
import { v2Deployment } from "./v2/deployments/machine";
import { v2Domain } from "./v2/domains/machine";
import { v2Preview } from "./v2/previews/machine";

export const desktopRequest = createDesktopRequestMachine();
export { deployment, preview, v2App, v2ConnectionFlow, v2Deployment, v2Domain, v2Preview };

export const machines: Machines<typeof schema> = defineMachines(
  schema,
  [desktopRequest, preview, deployment, v2ConnectionFlow, v2App, v2Preview, v2Deployment, v2Domain],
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
