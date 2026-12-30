import { defineMachines, type Machines } from "@convex-dev/state-machines";
import { createDesktopRequestMachine } from "@disposabl/kit/server/auth/desktop";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { appMachine } from "./apps/machine";
import { connectionFlowMachine } from "./connections/machine";
import { deploymentMachine } from "./deployments/machine";
import { domainMachine } from "./domains/machine";
import { notificationProviderMachine } from "./notifications/machine";
import { previewMachine } from "./previews/machine";
import {
  publishDraftMachine,
  publishStoreMachine,
  publishSubmissionMachine,
} from "./publish/machine";
import schema from "./schema";

export const desktopRequest = createDesktopRequestMachine();
export {
  appMachine,
  connectionFlowMachine,
  deploymentMachine,
  domainMachine,
  notificationProviderMachine,
  previewMachine,
  publishDraftMachine,
  publishStoreMachine,
  publishSubmissionMachine,
};

export const machines: Machines<typeof schema> = defineMachines(
  schema,
  [
    desktopRequest,
    connectionFlowMachine,
    appMachine,
    previewMachine,
    deploymentMachine,
    domainMachine,
    notificationProviderMachine,
    publishStoreMachine,
    publishDraftMachine,
    publishSubmissionMachine,
  ],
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

export const pruneOldAgentHistory = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number(), more: v.boolean() }),
  handler: async (ctx): Promise<{ deleted: number; more: boolean }> => {
    const res = await ctx.runMutation(components.agent.machines.pruneOldHistory, {
      before: Date.now() - 30 * 24 * 60 * 60 * 1000,
    });
    if (res.more) await ctx.scheduler.runAfter(0, internal.machines.pruneOldAgentHistory, {});
    return res;
  },
});
