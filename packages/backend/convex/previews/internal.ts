import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { getOwnedApp } from "../apps/internal";
import { latestDeployments } from "../deployments/internal";
import { brandDeployment, previewHostname, previewOriginFor } from "../lib/domains";
import schema from "../schema";

export const getArgs = { previewId: v.id("previews") };
const previewEntry = v.object({
  preview: schema.doc("previews"),
  deployments: v.array(schema.doc("deployments")),
});
export const getResult = v.union(previewEntry, v.null());
const args = { ...getArgs, userId: v.id("users") };

export function previewStatus(preview: Doc<"previews">, web?: Doc<"deployments"> | null) {
  if (!web || preview.status === "archived") return preview.status;
  return web.status === "success" ? "published" : "pending";
}

export async function resolvePreview(ctx: QueryCtx, preview: Doc<"previews">, app: Doc<"apps">) {
  const deployments = await latestDeployments(ctx, preview.appId, preview._id);
  const origin = previewOriginFor(app.slug, preview);
  // Existing previews may predate status tracking.
  const status = previewStatus(
    preview,
    deployments.find((d) => d.platform === "web"),
  );
  return {
    preview: { ...preview, status },
    deployments: deployments.map((d) => brandDeployment(d, origin)),
  };
}

export async function getPreview(ctx: QueryCtx, { userId, previewId }: ObjectType<typeof args>) {
  const preview = await ctx.db.get("previews", previewId);
  const app = preview ? await getOwnedApp(ctx, userId, preview.appId) : null;
  if (!preview || !app) return null;
  return resolvePreview(ctx, preview, app);
}

export const get = internalQuery({
  platforms: true,
  description: "View app previews.",
  args,
  returns: getResult,
  handler: getPreview,
});

export const list = internalQuery({
  platforms: true,
  description: "See app previews.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(previewEntry),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return [];
    const previews = await ctx.db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId))
      .collect();
    return Promise.all(previews.map((preview) => resolvePreview(ctx, preview, app)));
  },
});

export function findPreview(ctx: QueryCtx, appId: Id<"apps">, slug: string) {
  return ctx.db
    .query("previews")
    .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId).eq("previewSlug", slug))
    .unique();
}

export const create = internalMutation({
  args: schema.doc("previews").pick("appId", "branchId", "previewSlug").fields,
  returns: v.id("previews"),
  handler: async (ctx, input) => {
    const [preview, app] = await Promise.all([
      findPreview(ctx, input.appId, input.previewSlug),
      ctx.db.get("apps", input.appId),
    ]);
    const hostname = app ? previewHostname(app.slug, input.previewSlug) : undefined;
    if (preview) {
      if (!preview.hostname && hostname) await ctx.db.patch("previews", preview._id, { hostname });
      return preview._id;
    }
    return ctx.db.insert("previews", {
      ...input,
      ...(hostname ? { hostname } : {}),
      status: "pending",
    });
  },
});
