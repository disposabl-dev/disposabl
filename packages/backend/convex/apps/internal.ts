import { internalMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import slugify from "slugify";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { forUser } from "../connections/flows";
import schema, { feature, platform } from "../schema";

export const createFields = {
  name: v.string(),
  platforms: v.optional(v.array(platform)),
  features: v.optional(v.array(feature)),
};

export async function ownedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

export const get = internalQuery({
  platforms: true,
  description: "Read your app and its provisioning status.",
  // HTTP and MCP supply untrusted text. Normalize here so a malformed ID
  // yields a client error instead of a failed internal function invocation.
  args: { userId: v.id("users"), appId: v.string() },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: (ctx, { userId, appId }) => {
    const id = ctx.db.normalizeId("apps", appId);
    if (!id) throw new ConvexError("Invalid app ID.");
    return ownedApp(ctx, userId, id);
  },
});

export function targets(connection: Doc<"connections"> | null, app?: Doc<"apps">) {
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

async function uniqueSlug(ctx: QueryCtx, name: string) {
  const base = slugify(name, { lower: true, strict: true }) || "app";
  for (let n = 1; n <= 99; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const slug = base.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
    if (
      !(await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first())
    )
      return slug;
  }
  throw new ConvexError("Could not allocate a unique slug.");
}

export const create = internalMutation({
  platforms: true,
  description:
    "Create an app with a private GitHub repository and a Convex project in your connected accounts.",
  args: { userId: v.id("users"), ...createFields },
  returns: v.id("apps"),
  handler: async (ctx, { userId, name: rawName, platforms, features }): Promise<Id<"apps">> => {
    const name = rawName.trim();
    const length = [...name].length;
    if (length < 3 || length > 100 || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}]/u.test(name)) {
      throw new ConvexError("Use a name of 3–100 characters containing a letter or number.");
    }
    const { github, convex } = targets(await forUser(ctx, userId));
    const appId = await ctx.db.insert("apps", {
      userId,
      name,
      slug: await uniqueSlug(ctx, name),
      platforms: [...new Set<typeof platform.type>(["web", ...(platforms ?? ["android", "ios", "macos"])])],
      features: features ? [...new Set(features)] : ["authentication"],
      githubOwner: github.owner,
      githubInstallationId: github.installationId,
      convexTeamId: convex.teamId,
      provisioning: { status: "pending", updatedAt: Date.now() },
    });
    await ctx.scheduler.runAfter(0, internal.apps.provision.run, { appId });
    return appId;
  },
});
