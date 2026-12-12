import { paginationOptsValidator, paginationResultValidator, type PaginationResult } from "convex/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { query } from "../_generated/server";
import schema from "../schema";

export const get = query({
  args: { previewId: v.id("previews") },
  returns: v.union(schema.doc("previews"), v.null()),
  handler: async (ctx, args): Promise<Doc<"previews"> | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.previews.internal.get, { ...args, userId }) : null;
  },
});

export const list = query({
  args: { appId: v.id("apps"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(schema.doc("previews")),
  handler: async (ctx, args): Promise<PaginationResult<Doc<"previews">>> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.previews.internal.list, { ...args, userId })
      : { page: [], isDone: true, continueCursor: args.paginationOpts.cursor ?? "" };
  },
});
