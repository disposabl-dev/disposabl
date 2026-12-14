import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { action } from "../_generated/server";
import { createApp, createFields } from "./actions";

export const create = action({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args) => createApp(ctx, { ...args, userId: await requireUserId(ctx) }),
});
