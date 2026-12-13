import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { env, internalQuery, type QueryCtx } from "../_generated/server";
import { github, convex } from "../schema";

export function findAppConnection(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db
    .query("connections")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

export function requiredAppConnections(connection: Doc<"connections"> | null, app?: Doc<"apps">) {
  const { github, convex } = connection ?? {};
  if (!github)
    throw new ConvexError(
      `Connect your GitHub organization at ${env.CONVEX_SITE_URL}/connections?provider=github`,
    );
  if (!convex)
    throw new ConvexError(`Connect your Convex team at ${env.CONVEX_SITE_URL}/connections?provider=convex`);
  if (
    app &&
    (github.installationId !== app.githubInstallationId ||
      github.owner.toLowerCase() !== app.githubOwner.toLowerCase() ||
      convex.teamId !== app.convexTeamId)
  ) {
    throw new ConvexError("Reconnect the original GitHub organization and Convex team for this app.");
  }
  return { github, convex };
}

export const forCreation = internalQuery({
  args: { userId: v.id("users") },
  returns: v.object({ github, convex }),
  handler: async (ctx, { userId }) => requiredAppConnections(await findAppConnection(ctx, userId)),
});
