import { getAuthUserId } from "@convex-dev/auth/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

/**
 * The signed-in caller's app, or null when signed out, missing, or
 * owned by someone else. Returning null (never throwing) keeps
 * get-by-id queries usable in subscriptions without error boundaries
 * and leaks nothing about other users' ids.
 */
export async function getOwnedApp(
  ctx: QueryCtx | MutationCtx,
  appId: Id<"apps">,
): Promise<Doc<"apps"> | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const app = await ctx.db.get("apps", appId);
  if (!app || app.userId !== userId) return null;
  return app;
}
