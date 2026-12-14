import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v, type ObjectType } from "convex/values";
import { internalMutation, type QueryCtx } from "../_generated/server";
import schema, { convex, github, provider } from "../schema";
import { consume } from "./flows";

const args = { userId: v.id("users") };
const providers = provider.members.map(({ value }) => value);

function getConnections(ctx: QueryCtx, { userId }: ObjectType<typeof args>) {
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

export const save = internalMutation({
  args: {
    flowId: v.id("connectionFlows"),
    connection: v.union(v.object({ github }), v.object({ convex })),
  },
  returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const provider = "github" in connection ? "github" : "convex";
    const userId = await consume(ctx, flowId, provider);
    if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable.");
    const existing = await getConnections(ctx, { userId });
    if (existing?.[provider]) throw new ConvexError("Already connected. Retry app creation.");
    if (existing) await ctx.db.patch("connections", existing._id, connection);
    else await ctx.db.insert("connections", { userId, ...connection });
  },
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
