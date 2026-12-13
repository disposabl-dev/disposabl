import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { ActionCtx, QueryCtx } from "../_generated/server";

export async function requireUserId(ctx: QueryCtx | ActionCtx) {
  const userId = await getAuthUserId({
    auth: ctx.auth,
    // Actions accept the query arguments without the optional transaction limits.
    runQuery: (query, ...[args]) => ctx.runQuery(query, args),
  });
  if (!userId) throw new ConvexError("Sign in required");
  return userId;
}
