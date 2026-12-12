import { paginationOptsValidator, paginationResultValidator, type PaginationResult } from "convex/server";
import { createFields, ownedApp } from "./internal";
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query } from "../_generated/server";
import schema, { storeStage } from "../schema";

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

export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(schema.doc("apps")),
  handler: async (ctx, args): Promise<PaginationResult<Doc<"apps">>> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.apps.internal.list, { ...args, userId })
      : { page: [], isDone: true, continueCursor: args.paginationOpts.cursor ?? "" };
  },
});

// An owner's note about the store console, independent of CI deployment success.
export const setManualStoreStatus = mutation({
  args: {
    ...appArgs, store: v.union(v.literal("ios"), v.literal("android")),
    stage: v.union(storeStage, v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { appId, store, stage }) => {
    const userId = await getAuthUserId(ctx);
    const app = userId && await ownedApp(ctx, userId, appId);
    if (!app?.platforms?.includes(store) || app.provisioning?.status === "deleting") {
      throw new ConvexError("Store unavailable.");
    }
    const status = { ...app.manualStoreStatus };
    if (stage === null) delete status[store];
    else status[store] = stage;
    await ctx.db.patch("apps", appId, { manualStoreStatus: status });
    return null;
  },
});
