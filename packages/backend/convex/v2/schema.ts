import { defineTable } from "convex/server";
import { v } from "convex/values";

// One billing & sandbox lease account per user across v2 conversations.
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
