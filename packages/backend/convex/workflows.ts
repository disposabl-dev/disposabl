import { WorkflowManager } from "@convex-dev/workflow";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";

const workflow = new WorkflowManager(components.workflow, { workpoolOptions: { maxParallelism: 10 } });

export const agentWorkflow = workflow
  .define({
    args: { agentId: v.string(), userId: v.id("users"), promptMessageId: v.string(), order: v.number() },
    returns: v.null(),
  })
  .handler(async (step, args): Promise<null> => {
    // Retrying a stream could execute a shell command twice.
    return step.runAction(internal.agents.internal.respond, args, { retry: false });
  });
