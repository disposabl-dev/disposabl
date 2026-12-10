import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import schema from "./schema";

/** App ownership is inherited by its previews and deployments. */
export async function getOwnedApp(
  ctx: QueryCtx,
  appId: Id<"apps">,
): Promise<Doc<"apps"> | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

const MAX_SLUG_LENGTH = 64;
const MAX_SLUG_SUFFIX = 99;

function slugFromName(name: string) {
  if (!/[\p{L}\p{N}]/u.test(name)) {
    throw new Error("name must contain a letter or number");
  }
  return (
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{M}/gu, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+/, "")
      .slice(0, MAX_SLUG_LENGTH)
      .replace(/-+$/, "") || "app"
  );
}

export const create = mutation({
  args: { name: v.string() },
  returns: v.id("apps"),
  handler: async (ctx, { name: rawName }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Unauthenticated");
    const name = rawName.trim();
    if (!name) throw new Error("name is required");

    const base = slugFromName(name);
    const connection = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();

    for (let suffix = 1; suffix <= MAX_SLUG_SUFFIX; suffix++) {
      const ending = suffix === 1 ? "" : `-${suffix}`;
      const slug =
        base.slice(0, MAX_SLUG_LENGTH - ending.length).replace(/-+$/, "") + ending;
      const existing = await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first();
      if (!existing) {
        return ctx.db.insert("apps", {
          userId,
          slug,
          name,
          githubOwner: connection?.github?.owner,
        });
      }
    }
    throw new Error("Could not allocate a unique slug");
  },
});

export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: (ctx, { appId }) => getOwnedApp(ctx, appId),
});
