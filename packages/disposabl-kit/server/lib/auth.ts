import { getAuthUserId } from "@convex-dev/auth/server";
import type { GenericActionCtx, GenericDataModel } from "convex/server";
import { ConvexError } from "convex/values";

type AuthCtx = Pick<GenericActionCtx<GenericDataModel>, "auth" | "runQuery">;

export async function requireUserId(ctx: AuthCtx) {
  const userId = await getAuthUserId({
    auth: ctx.auth,
    // Actions accept the query arguments without the optional transaction limits.
    runQuery: (query, ...[args]) => ctx.runQuery(query, args),
  });
  if (!userId) throw new ConvexError("Sign in required");
  return userId;
}
