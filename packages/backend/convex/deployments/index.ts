import { paginationOptsValidator, paginationResultValidator, type PaginationResult } from "convex/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { query } from "../_generated/server";
import schema from "../schema";

export const get = query({
  args: { deploymentId: v.id("deployments") },
  returns: v.union(schema.doc("deployments"), v.null()),
  handler: async (ctx, args): Promise<Doc<"deployments"> | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.deployments.internal.get, { ...args, userId }) : null;
  },
});

export const list = query({
  args: { appId: v.id("apps"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(schema.doc("deployments")),
  handler: async (ctx, args): Promise<PaginationResult<Doc<"deployments">>> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.deployments.internal.list, { ...args, userId })
      : { page: [], isDone: true, continueCursor: args.paginationOpts.cursor ?? "" };
  },
});
