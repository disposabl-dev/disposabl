import { internalMutation, internalQuery } from "@disposabl-kit/server";
import { ConvexError, v, type Infer } from "convex/values";
import { appSlugPattern, branchPreviewOrigin, brandedResult, hostnameLabel, previewOrigin } from "../../../disposabl-kit/server/domains";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { findAppBySlug, ownedApp, requireOwnedApp } from "../apps/internal";
import { appSlugArgs } from "../apps/validators";
import { defaultPagination } from "../lib/pagination";
import { createArgs, getArgs, listArgs, preview, previewOrNull, previewPage, previewRef, removeArgs } from "./validators";

const identity = { userId: v.id("users") };

export async function findPullRequestPreview(ctx: Pick<QueryCtx, "db">, appSlug: string, pullRequest: number) {
  return (await ctx.db.query("previews")
    .withIndex("by_githubPullRequest_and_appSlug", q => q.eq("githubPullRequest", pullRequest).eq("appSlug", appSlug))
    .unique()) ?? ctx.db.query("previews")
    .withIndex("by_previewSlug", q => q.eq("previewSlug", `${appSlug}--pr-${pullRequest}`))
    .unique();
}

function findPreviewBySlug(ctx: Pick<QueryCtx, "db">, slug: string) {
  const legacy = /^([a-z0-9]+(?:-[a-z0-9]+)*)--pr-([1-9]\d*)$/.exec(slug);
  if (legacy && Number.isSafeInteger(Number(legacy[2]))) {
    return findPullRequestPreview(ctx, legacy[1], Number(legacy[2]));
  }
  return ctx.db.query("previews").withIndex("by_previewSlug", q => q.eq("previewSlug", slug)).unique();
}

export async function selectPreviewOrigin(
  ctx: Pick<QueryCtx, "db">, appSlug: string, repositoryId: number, pullRequest: number, previewSlug: string,
) {
  const legacyOrigin = previewOrigin(appSlug, repositoryId, pullRequest);
  if (previewSlug === `${appSlug}--pr-${pullRequest}`) return legacyOrigin;
  const origin = branchPreviewOrigin(previewSlug, repositoryId, pullRequest);
  const label = hostnameLabel(new URL(origin).hostname);
  if (label && (!appSlugPattern.test(label) || !await findAppBySlug(ctx, label))) return origin;
  return legacyOrigin;
}

export function presentPreview(row: Doc<"previews">, app: Doc<"apps">): Infer<typeof preview> {
  const { _id, platforms, githubPullRequest, publicOrigin, ...fields } = row;
  const pr = githubPullRequest ?? Number(/^pr-([1-9]\d*)$/.exec(row.previewName)?.[1]);
  const origin = publicOrigin ?? (pr && app.githubRepositoryId ? previewOrigin(app.slug, app.githubRepositoryId, pr) : undefined);
  return {
    ...fields, appId: app._id, appName: app.name, previewId: _id,
    platforms: origin ? { ...platforms, web: brandedResult(platforms.web, origin),
      api: brandedResult(platforms.api, origin), mcp: brandedResult(platforms.mcp, origin) } : platforms,
  };
}

async function ownedPreview(ctx: Pick<QueryCtx, "db">, userId: Id<"users">, { previewId, previewSlug }: Infer<typeof previewRef>) {
  if ((!previewId && !previewSlug) || (previewId && previewSlug !== undefined)) {
    throw new ConvexError("Provide either previewId or previewSlug.");
  }
  const row = previewId ? await ctx.db.get("previews", previewId) : await findPreviewBySlug(ctx, previewSlug ?? "");
  if (!row) return null;

  const app = await ownedApp(ctx, userId, { appSlug: row.appSlug });
  return app ? { row, app } : null;
}

export const create = internalMutation({
  platforms: true,
  description: "Create or get a named preview for an app.",
  args: { ...identity, ...createArgs },
  returns: preview,
  handler: async (ctx, { userId, previewName, ...ref }) => {
    const app = await requireOwnedApp(ctx, userId, ref);
    const name = previewName.trim();
    if (!name || name.length > 200) throw new ConvexError("Preview name must be 1–200 characters.");

    const nameSlug = name.normalize("NFKC").toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "");
    if (!/[\p{L}\p{N}]/u.test(nameSlug)) {
      throw new ConvexError("Preview name must contain a letter or number.");
    }
    const previewSlug = `${app.slug}--${nameSlug}`;
    const existing = await findPreviewBySlug(ctx, previewSlug);
    if (existing) {
      if (existing.appSlug === app.slug &&
          (existing.previewName === name || (existing.githubPullRequest && name === `pr-${existing.githubPullRequest}`))) {
        return presentPreview(existing, app);
      }
      throw new ConvexError("A preview with this slug already exists. Choose another name.");
    }

    const id = await ctx.db.insert("previews", { appSlug: app.slug, previewName: name, previewSlug, platforms: {} });
    const row = await ctx.db.get("previews", id);
    if (!row) throw new ConvexError("Preview could not be saved.");
    return presentPreview(row, app);
  },
});

export const list = internalQuery({
  platforms: true,
  description: "List an app's previews.",
  args: { ...identity, ...listArgs },
  returns: previewPage,
  handler: async (ctx, { userId, paginationOpts = defaultPagination, newestFirst, ...ref }) => {
    const app = await requireOwnedApp(ctx, userId, ref);
    const page = await ctx.db.query("previews")
      .withIndex("by_appSlug", q => q.eq("appSlug", app.slug))
      .order(newestFirst ? "desc" : "asc")
      .paginate(paginationOpts);
    return { ...page, page: page.page.map(row => presentPreview(row, app)) };
  },
});

export const get = internalQuery({
  platforms: true,
  description: "Get a preview by its slug or ID.",
  args: { ...identity, ...getArgs },
  returns: previewOrNull,
  handler: async (ctx, { userId, ...ref }) => {
    const result = await ownedPreview(ctx, userId, ref);
    return result ? presentPreview(result.row, result.app) : null;
  },
});

export const remove = internalMutation({
  platforms: true,
  description: "Delete a preview record.",
  args: { ...identity, ...removeArgs },
  returns: v.null(),
  handler: async (ctx, { userId, confirm: _confirm, ...ref }) => {
    const result = await ownedPreview(ctx, userId, ref);
    if (result) await ctx.db.delete("previews", result.row._id);
    return null;
  },
});

export const removeForApp = internalMutation({
  args: appSlugArgs,
  returns: v.null(),
  handler: async (ctx, { appSlug }): Promise<null> => {
    if (await findAppBySlug(ctx, appSlug)) return null;

    const batchSize = 100;
    const rows = await ctx.db.query("previews")
      .withIndex("by_appSlug", q => q.eq("appSlug", appSlug))
      .take(batchSize);
    await Promise.all(rows.map(row => ctx.db.delete("previews", row._id)));
    if (rows.length === batchSize) await ctx.scheduler.runAfter(0, internal.previews.internal.removeForApp, { appSlug });
    return null;
  },
});
