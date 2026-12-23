import { v } from "convex/values";
import { mutation, query } from "./_generated/server.js";

export const getMessages = query({
  args: { userId: v.string() },
  returns: v.array(v.any()),
  handler: async () => [],
});

export const sendMessage = mutation({
  args: { userId: v.string(), message: v.optional(v.string()) },
  returns: v.object({ userMessageId: v.string(), steered: v.boolean() }),
  handler: async () => ({ userMessageId: "", steered: false }),
});

export const stopMessage = mutation({
  args: { userId: v.string() },
  returns: v.boolean(),
  handler: async () => false,
});
