import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { mutation } from "../functions";
import { secretTarget } from "../schema";
import { oauthProvider, platform as platformValidator } from "../states";
import {
  accountAppleAuthArg,
  accountView,
  appAppleAuthArg,
  appleStoreArg,
  appView,
  disconnectSlot,
  googleAuthArg,
  keystoreArg,
  presentAccount,
  pushProvisionView,
  syncView,
} from "./internal";

export const get = query({
  args: {},
  returns: accountView,
  handler: async (ctx): Promise<Infer<typeof accountView>> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.connections.internal.get, { userId }) : presentAccount(null);
  },
});

export const getApp = query({
  args: { appId: v.id("apps") },
  returns: v.union(appView, v.null()),
  handler: async (ctx, { appId }): Promise<Infer<typeof appView> | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.connections.internal.getApp, { userId, appId }) : null;
  },
});

export const startFlow = action({
  args: { provider: oauthProvider },
  returns: v.object({ url: v.string(), fallbackUrl: v.optional(v.string()) }),
  handler: async (ctx, { provider }): Promise<{ url: string; fallbackUrl?: string }> =>
    ctx.runAction(internal.connections.internal.startFlow, { userId: await requireUserId(ctx), provider }),
});

export const save = action({
  args: {
    appleAuth: v.optional(accountAppleAuthArg),
    googleAuth: v.optional(googleAuthArg),
    apple: v.optional(appleStoreArg),
    play: v.optional(v.object({ serviceAccount: v.string() })),
  },
  returns: accountView,
  handler: async (ctx, args): Promise<Infer<typeof accountView>> =>
    ctx.runAction(internal.connections.internal.save, { ...args, userId: await requireUserId(ctx) }),
});

export const disconnect = mutation({
  args: { slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { slot }): Promise<null> =>
    ctx.runMutation(internal.connections.internal.disconnect, { userId: await requireUserId(ctx), slot }),
});

export const setApp = action({
  args: {
    appId: v.id("apps"),
    appleAuth: v.optional(v.union(appAppleAuthArg, v.null())),
    appleAuthDisabled: v.optional(v.boolean()),
    googleAuth: v.optional(v.union(googleAuthArg, v.null())),
    googleAuthDisabled: v.optional(v.boolean()),
    androidKeystore: v.optional(v.union(keystoreArg, v.null())),
    sync: v.optional(v.boolean()),
  },
  returns: v.object({ appId: v.id("apps"), synced: v.optional(syncView) }),
  handler: async (ctx, args): Promise<{ appId: typeof args.appId; synced?: Infer<typeof syncView> }> =>
    ctx.runAction(internal.connections.internal.setApp, { ...args, userId: await requireUserId(ctx) }),
});

export const setSecret = action({
  args: { appId: v.id("apps"), name: v.string(), value: v.string(), target: secretTarget, sync: v.optional(v.boolean()) },
  returns: v.object({ name: v.string(), target: secretTarget, syncedGithub: v.boolean(), syncedConvex: v.boolean() }),
  handler: async (ctx, args): Promise<{ name: string; target: Infer<typeof secretTarget>; syncedGithub: boolean; syncedConvex: boolean }> =>
    ctx.runAction(internal.connections.internal.setSecret, { ...args, userId: await requireUserId(ctx) }),
});

export const removeSecret = action({
  args: { appId: v.id("apps"), name: v.string(), syncRemote: v.optional(v.boolean()) },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, args): Promise<{ removed: boolean }> =>
    ctx.runAction(internal.connections.internal.removeSecret, { ...args, userId: await requireUserId(ctx) }),
});

export const syncApp = action({
  args: { appId: v.id("apps"), includeIap: v.optional(v.boolean()) },
  returns: syncView,
  handler: async (ctx, args): Promise<Infer<typeof syncView>> =>
    ctx.runAction(internal.connections.internal.syncApp, { ...args, userId: await requireUserId(ctx) }),
});

export const provisionPush = action({
  args: {
    appId: v.id("apps"),
    bundleId: v.optional(v.string()),
    packageName: v.optional(v.string()),
    platforms: v.optional(v.array(platformValidator)),
  },
  returns: pushProvisionView,
  handler: async (ctx, args): Promise<Infer<typeof pushProvisionView>> =>
    ctx.runAction(internal.connections.internal.provisionPush, { ...args, userId: await requireUserId(ctx) }),
});
