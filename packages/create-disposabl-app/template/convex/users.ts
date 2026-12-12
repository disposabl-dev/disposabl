import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

export const createUser = internalMutation({
  args: { method: v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }) },
  returns: v.id("users"),
  handler: ctx => ctx.db.insert("users", {}),
});

export const current = internalQuery({
  args: {},
  returns: v.union(v.id("users"), v.null()),
  handler: ctx => getAuthUserId(ctx),
});
