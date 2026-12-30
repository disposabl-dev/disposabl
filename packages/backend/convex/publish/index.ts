import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, query } from "../_generated/server";
import { mutation } from "../functions";
import { publishStoreKind } from "../states";
import {
  connectResultView,
  discardResultView,
  dryRunResultView,
  publishOverview,
  stageChangeInput,
  stageResultView,
  storeActionArg,
  submitResultView,
  syncResultView,
  uploadMediaResultView,
  type ConnectResult,
  type DiscardResult,
  type DryRunResult,
  type PublishOverview,
  type StageResult,
  type SubmitResult,
  type SyncResult,
  type UploadMediaResult,
} from "./shared";

export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(publishOverview, v.null()),
  handler: async (ctx, { appId }): Promise<PublishOverview | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    try {
      return await ctx.runQuery(internal.publish.internal.get, { userId, appId });
    } catch {
      return null;
    }
  },
});

export const connect = action({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    identifier: v.optional(v.string()),
  },
  returns: connectResultView,
  handler: async (ctx, args): Promise<ConnectResult> =>
    ctx.runAction(internal.publish.internal.connect, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const sync = action({
  args: {
    appId: v.id("apps"),
    store: v.optional(publishStoreKind),
  },
  returns: syncResultView,
  handler: async (ctx, args): Promise<SyncResult> =>
    ctx.runAction(internal.publish.internal.sync, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const uploadMedia = action({
  args: {
    appId: v.id("apps"),
    fileName: v.string(),
    mimeType: v.optional(v.string()),
    dataBase64: v.string(),
  },
  returns: uploadMediaResultView,
  handler: async (ctx, args): Promise<UploadMediaResult> =>
    ctx.runAction(internal.publish.internal.uploadMedia, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const stage = mutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    changes: v.array(stageChangeInput),
    identifier: v.optional(v.string()),
  },
  returns: stageResultView,
  handler: async (ctx, args): Promise<StageResult> =>
    ctx.runMutation(internal.publish.internal.stage, {
      ...args,
      userId: await requireUserId(ctx),
      source: "web",
    }),
});

export const dryRun = action({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    remoteValidate: v.optional(v.boolean()),
  },
  returns: dryRunResultView,
  handler: async (ctx, args): Promise<DryRunResult> =>
    ctx.runAction(internal.publish.internal.dryRun, {
      ...args,
      userId: await requireUserId(ctx),
      source: "web",
    }),
});

export const submit = mutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    expectedRevision: v.optional(v.number()),
    submitForReview: v.optional(v.boolean()),
    createNewVersionString: v.optional(v.string()),
    attachBuildId: v.optional(v.string()),
    changesNotSentForReview: v.optional(v.boolean()),
  },
  returns: submitResultView,
  handler: async (ctx, args): Promise<SubmitResult> =>
    ctx.runMutation(internal.publish.internal.submit, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const discard = mutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    reopen: v.optional(v.boolean()),
  },
  returns: discardResultView,
  handler: async (ctx, args): Promise<DiscardResult> =>
    ctx.runMutation(internal.publish.internal.discard, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const storeAction = action({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    storeAction: storeActionArg,
  },
  returns: v.object({ ok: v.boolean(), summary: v.string() }),
  handler: async (ctx, args): Promise<{ ok: boolean; summary: string }> =>
    ctx.runAction(internal.publish.internal.action, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const addComment = mutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    body: v.string(),
    title: v.optional(v.string()),
    submissionId: v.optional(v.id("publishSubmissions")),
    draftId: v.optional(v.id("publishDrafts")),
  },
  returns: v.object({ eventId: v.id("publishEvents") }),
  handler: async (ctx, args): Promise<{ eventId: Id<"publishEvents"> }> =>
    ctx.runMutation(internal.publish.internal.addComment, {
      ...args,
      userId: await requireUserId(ctx),
      source: "web",
    }),
});

export const checkSubmission = action({
  args: { submissionId: v.id("publishSubmissions") },
  returns: v.object({ ok: v.boolean(), message: v.string() }),
  handler: async (ctx, args): Promise<{ ok: boolean; message: string }> =>
    ctx.runAction(internal.publish.internal.checkSubmission, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});
