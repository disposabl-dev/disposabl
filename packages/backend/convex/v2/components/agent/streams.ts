import { v } from "convex/values";
import { components } from "./_generated/api.js";
import { mutation, query } from "./_generated/server.js";

const vDelta = v.object({
  streamId: v.string(),
  start: v.number(),
  end: v.number(),
  parts: v.array(v.any()),
});

export const create = mutation({
  args: {
    threadId: v.string(),
    userId: v.optional(v.string()),
    order: v.number(),
    stepOrder: v.number(),
    agentName: v.optional(v.string()),
    model: v.optional(v.string()),
    provider: v.optional(v.string()),
    providerOptions: v.optional(v.record(v.string(), v.record(v.string(), v.any()))),
    format: v.optional(v.union(v.literal("UIMessageChunk"), v.literal("TextStreamPart"))),
    toolResultRows: v.optional(v.literal("perResult")),
  },
  returns: v.string(),
  handler: (ctx, args) => ctx.runMutation(components.agent.streams.create, args),
});

export const heartbeat = mutation({
  args: { streamId: v.string() },
  returns: v.null(),
  handler: (ctx, args) => ctx.runMutation(components.agent.streams.heartbeat, args),
});

export const addDelta = mutation({
  args: {
    ...vDelta.fields,
    fileRefs: v.optional(v.array(v.object({ fileId: v.string(), url: v.string() }))),
  },
  returns: v.boolean(),
  handler: (ctx, args) => ctx.runMutation(components.agent.streams.addDelta, args),
});

export const list = query({
  args: {
    threadId: v.string(),
    startOrder: v.optional(v.number()),
    statuses: v.optional(
      v.array(v.union(v.literal("streaming"), v.literal("finished"), v.literal("aborted"))),
    ),
  },
  returns: v.array(v.any()),
  handler: (ctx, args) => ctx.runQuery(components.agent.streams.list, args),
});

export const finish = mutation({
  args: { streamId: v.string(), finalDelta: v.optional(vDelta) },
  returns: v.null(),
  handler: (ctx, args) => ctx.runMutation(components.agent.streams.finish, args),
});

export const fail = mutation({
  args: { streamId: v.string(), reason: v.string(), finalDelta: v.optional(vDelta) },
  returns: v.boolean(),
  handler: (ctx, args) => ctx.runMutation(components.agent.streams.fail, args),
});
