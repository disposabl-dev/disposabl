import { ConvexError, v, type Infer } from "convex/values";
import { appOrigin } from "../../../disposabl-kit/server/domains";
import { api, internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { requireUserId } from "../lib/requireUserId";
import { findAppBySlug } from "./internal";
import { appRef, appOrNull, appPage, createdApp, createArgs, listArgs, removeArgs } from "./validators";

const publicApp = v.object({
  found: v.boolean(),
  appName: v.string(),
  appSlug: v.string(),
  webUrl: v.string(),
  appStoreUrl: v.string(),
  playStoreUrl: v.string(),
});

function storeUrl(url: string | undefined, hostPrefix: string): string {
  return typeof url === "string" && url.startsWith(hostPrefix) ? url : "";
}

export const list = query({
  args: listArgs,
  returns: appPage,
  handler: async (ctx, args): Promise<Infer<typeof appPage>> =>
    ctx.runQuery(internal.apps.internal.list, { ...args, userId: await requireUserId(ctx) }),
});

export const get = query({
  args: appRef.fields,
  returns: appOrNull,
  handler: async (ctx, args): Promise<Infer<typeof appOrNull>> =>
    ctx.runQuery(internal.apps.internal.get, { ...args, userId: await requireUserId(ctx) }),
});

export const getPublic = query({
  args: { appSlug: v.string() },
  returns: publicApp,
  handler: async (ctx, { appSlug }): Promise<Infer<typeof publicApp>> => {
    const row = await findAppBySlug(ctx, appSlug.trim().toLowerCase());
    if (!row) {
      return { found: false, appName: "", appSlug: "", webUrl: "", appStoreUrl: "", playStoreUrl: "" };
    }
    const webUrl = row.convexSiteUrl ? appOrigin(row.slug) : "";
    const appStoreUrl =
      storeUrl(row.live?.ios?.url, "https://apps.apple.com/") ||
      storeUrl(row.prod?.ios?.url, "https://apps.apple.com/");
    const playStoreUrl =
      storeUrl(row.live?.android?.url, "https://play.google.com/") ||
      storeUrl(row.prod?.android?.url, "https://play.google.com/");
    return {
      found: true,
      appName: row.name,
      appSlug: row.slug,
      webUrl,
      appStoreUrl,
      playStoreUrl,
    };
  },
});

export const create = action({
  args: createArgs,
  returns: createdApp,
  handler: async (ctx, args): Promise<Infer<typeof createdApp>> => {
    const userId = await ctx.runQuery(api.auth.viewerId, {});
    if (!userId) throw new ConvexError("Sign in to continue.");
    return ctx.runAction(internal.apps.actions.create.provision, { ...args, userId });
  },
});

export const remove = action({
  args: removeArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const userId = await ctx.runQuery(api.auth.viewerId, {});
    if (!userId) throw new ConvexError("Sign in to continue.");
    return ctx.runAction(internal.apps.actions.remove.destroy, { ...args, userId });
  },
});
