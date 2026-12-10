import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

type Connection = Doc<"connections"> | null;

export function findAppConnection(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db.query("connections").withIndex("by_userId", q => q.eq("userId", userId)).unique();
}

export function requiredGitHubConnection(connection: Connection, app?: Doc<"apps">) {
  const github = connection?.github;
  if (!github) throw new ConvexError("Connect your GitHub organization to set up an app.");
  const owner = app?.githubOwner;
  const installation = app?.provisioning?.githubInstallationId;
  if ((owner && owner.toLowerCase() !== github.owner.toLowerCase()) ||
      (installation && installation !== github.installationId)) {
    throw new ConvexError("Reconnect the GitHub installation originally selected for this app.");
  }
  return github;
}

export function requiredConvexConnection(connection: Connection, app?: Doc<"apps">) {
  const convex = connection?.convex;
  if (!convex) throw new ConvexError("Connect your Convex team to set up an app.");
  const team = app?.provisioning?.convexTeamId;
  if (team !== undefined && team !== convex.teamId) {
    throw new ConvexError("Reconnect the Convex team originally selected for this app.");
  }
  return convex;
}
