import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query } from "../_generated/server";
import schema from "../schema";
import { createFields } from "./internal";

const appArgs = { appId: v.id("apps") };

export const create = mutation({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> =>
    ctx.runMutation(internal.apps.internal.create, { ...args, userId: await requireUserId(ctx) }),
});

export const get = query({
  args: appArgs,
  returns: v.union(schema.doc("apps"), v.null()),
  handler: async (ctx, args): Promise<Doc<"apps"> | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.apps.internal.get, { ...args, userId }) : null;
  },
});

export const retryProvisioning = mutation({
  args: appArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> =>
    ctx.runMutation(internal.apps.internal.retryProvisioning, { ...args, userId: await requireUserId(ctx) }),
});
