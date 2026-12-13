import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export function findAppConnection(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db
    .query("connections")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

export function requiredAppConnections(connection: Doc<"connections"> | null, app?: Doc<"apps">) {
  const { github, convex } = connection ?? {};
  if (!github) throw new ConvexError("Connect your GitHub organization to set up an app.");
  if (!convex) throw new ConvexError("Connect your Convex team to set up an app.");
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
