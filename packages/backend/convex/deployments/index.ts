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
