import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { ensure } from "../lib/core";
import schema, { provider } from "../schema";

const providers = provider.members.map(({ value }) => value);
export const connectionKey = (conn: Doc<"connections">["github" | "convex"]) =>
  !conn ? undefined : "sealedAccessToken" in conn ? conn.sealedAccessToken : `${conn.installationId}:${conn.owner}:${conn.member.id}:${conn.member.login}`;
export async function getConnections(ctx: QueryCtx, userId: Id<"users">) {
  ensure(await ctx.db.get("users", userId), "Account unavailable.");
  return ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
}
export const get = internalQuery({ args: { userId: v.id("users") }, returns: v.union(schema.doc("connections"), v.null()), handler: (ctx, { userId }) => getConnections(ctx, userId) });
export const updateGithubTokens = internalMutation({
  args: { userId: v.id("users"), installationId: v.string(), sealedUserToken: v.string(), sealedRefreshToken: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, { userId, installationId, sealedUserToken, sealedRefreshToken }) => {
    const saved = await getConnections(ctx, userId);
    if (saved?.github?.installationId === installationId) await ctx.db.patch("connections", saved._id, { github: { ...saved.github, sealedUserToken, sealedRefreshToken } });
    return null;
  },
});
export const list = internalQuery({ platforms: true, description: "See connected accounts.", args: { userId: v.id("users") }, returns: v.array(provider), handler: async (ctx, { userId }) => { const conns = await getConnections(ctx, userId); return providers.filter((name) => conns?.[name]); } });
