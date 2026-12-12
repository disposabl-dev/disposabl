import { createFields } from "./internal";
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query } from "../_generated/server";
import schema from "../schema";

const appArgs = { appId: v.id("apps") };

export const get = query({
  args: appArgs,
  returns: v.union(schema.doc("apps"), v.null()),
  handler: async (ctx, args): Promise<Doc<"apps"> | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.apps.internal.get, { ...args, userId }) : null;
  },
});

export const create = mutation({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Unauthenticated");
    return ctx.runMutation(internal.apps.internal.create, { ...args, userId });
  },
});

export const retryProvisioning = mutation({
  args: appArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Unauthenticated");
    return ctx.runMutation(internal.apps.internal.retryProvisioning, { ...args, userId });
  },
});

const deleteApp = mutation({
  args: appArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Unauthenticated");
    return ctx.runMutation(internal.apps.internal.delete, { ...args, userId });
  },
});

export { deleteApp as delete };
