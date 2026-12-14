import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ensure } from "../lib/oauth";
import schema, { provider } from "../schema";

const args = { userId: v.id("users") };
const providers = provider.members.map(({ value }) => value);

export function githubIdentity(github: Doc<"connections">["github"]) {
  if (!github) return;
  const { installationId, owner, member } = github;
  return `${installationId}:${owner}:${member.id}:${member.login}`;
}

export async function getConnections(ctx: QueryCtx, userId: Id<"users">) {
  ensure(await ctx.db.get("users", userId), "Account unavailable.");
  return ctx.db
    .query("connections")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

export const get = internalQuery({
  args,
  returns: v.union(schema.doc("connections"), v.null()),
  handler: (ctx, { userId }) => getConnections(ctx, userId),
});

export const list = internalQuery({
  platforms: true,
  description: "List the providers connected to your account.",
  args,
  returns: v.array(provider),
  handler: async (ctx, { userId }) => {
    const connections = await getConnections(ctx, userId);
    return providers.filter((name) => connections?.[name]);
  },
});
