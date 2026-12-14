import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { v, type ObjectType } from "convex/values";
import type { QueryCtx } from "../_generated/server";
import schema, { provider } from "../schema";

const args = { userId: v.id("users") };
const providers = provider.members.map(({ value }) => value);

export function getConnections(ctx: QueryCtx, { userId }: ObjectType<typeof args>) {
  return ctx.db
    .query("connections")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

export const get = internalQuery({
  args,
  returns: v.union(schema.doc("connections"), v.null()),
  handler: getConnections,
});

export const list = internalQuery({
  platforms: true,
  description: "List the providers connected to your account.",
  args,
  returns: v.array(provider),
  handler: async (ctx, args) => {
    const connections = await getConnections(ctx, args);
    return providers.filter((name) => connections?.[name]);
  },
});
