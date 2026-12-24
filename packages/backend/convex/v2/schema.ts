import { defineTable } from "convex/server";
import { v } from "convex/values";

// One account across every v2 conversation, even before the first bash call.
export const v2Tables = {
  agentUsageV2: defineTable({
    userId: v.id("users"),
    remainder: v.number(),
    pending: v.record(v.string(), v.number()),
    sandbox: v.optional(
      v.object({
        provider: v.union(v.literal("boat"), v.literal("cubicle")),
        through: v.number(),
        touched: v.number(),
        stopping: v.optional(v.boolean()),
      }),
    ),
  }).index("by_userId", ["userId"]),
};
