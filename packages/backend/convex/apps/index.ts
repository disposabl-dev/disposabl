import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action } from "../_generated/server";
import { createFields } from "./actions";

export const create = action({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> =>
    ctx.runAction(internal.apps.actions.create, { ...args, userId: await requireUserId(ctx) }),
});
