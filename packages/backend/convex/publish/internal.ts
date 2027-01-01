import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import {
  classifyChangePolicy,
  getFieldSpec,
  normalizeStorePlatform,
  validateFieldValue,
  type StoreKind,
} from "@disposabl/store-clients/policies";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { resolveAppAccess } from "../apps/access";
import { internalMutation, internalQuery, platform } from "../functions";
import { base64ToBytes, ensure, sealSecret, unsealSecret } from "../lib/core";
import { defined, SCOPES } from "../lib/crypto";
import { publishDraftMachine, publishStoreMachine, publishSubmissionMachine } from "../machines";
import schema, { appleStoreAppConnection, playStoreAppConnection } from "../schema";
import {
  publishChangeOp,
  publishDryRunSummary,
  publishEventKind,
  publishEventSource,
  publishStoreKind,
  publishSubjectType,
} from "../states";
import { storeRateLimiter } from "./rateLimits";
import {
  connectResultView,
  discardResultView,
  dryRunResultView,
  extractLiveFieldValue,
  inferResourceForField,
  isSecretPublishField,
  notificationEmailForToken,
  previewUrlsForApp,
  publishOverview,
  redactChangeForClient,
  sanitizeSnapshotJsonForClient,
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

const MAX_PUBLISH_MEDIA_BYTES = 10 * 1024 * 1024;

function detectAllowedMediaMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  return null;
}

async function cleanupUnreferencedDraftMedia(
  ctx: {
    db: {
      query: QueryCtx["db"]["query"];
      system: QueryCtx["db"]["system"];
    };
    storage: { delete: (id: Id<"_storage">) => Promise<void> };
  },
  appId: Id<"apps">,
  candidateIds: Iterable<Id<"_storage">>,
  excludeDraftIds: Set<Id<"publishDrafts">>,
) {
  const candidates = [...new Set(candidateIds)];
  if (candidates.length === 0) return;
  const remainingDrafts = await ctx.db
    .query("publishDrafts")
    .withIndex("by_app_store", (q) => q.eq("appId", appId))
    .collect();
  const stillUsed = new Set<Id<"_storage">>();
  for (const d of remainingDrafts) {
    if (excludeDraftIds.has(d._id)) continue;
    for (const c of d.changes) {
      if (c.mediaStorageId) stillUsed.add(c.mediaStorageId);
    }
  }
  for (const sid of candidates) {
    if (stillUsed.has(sid)) continue;
    if (await ctx.db.system.get("_storage", sid)) {
      await ctx.storage.delete(sid);
    }
  }
}

function containsExactVersionToken(haystack: string, hint: string): boolean {
  const escaped = hint.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return false;
  return new RegExp(`(?<![a-z0-9._-])${escaped}(?![a-z0-9._-])`, "i").test(haystack);
}

function extractVersionTokens(text: string): string[] {
  const tokens = new Set<string>();
  for (const m of text.matchAll(/\b\d+\.\d+(?:\.\d+)?\b/g)) tokens.add(m[0]);
  for (const m of text.matchAll(/\(\s*v?(\d+)\s*\)/gi)) {
    if (m[1]) tokens.add(m[1]);
  }
  return [...tokens];
}

function hasAnyVersionToken(label: string): boolean {
  return (
    /\b\d+\.\d+(?:\.\d+)?\b/.test(label) ||
    /\(\s*v?\d+\s*\)/i.test(label) ||
    /\bversion\s*code\s*\d+\b/i.test(label)
  );
}

function changeIdentityKey(c: {
  field: string;
  locale?: string;
  platform?: string;
  track?: string;
  targetId?: string;
  slotType?: string;
  op: string;
  externalMediaId?: string;
}): string {
  if (c.field === "review.submit") {
    return `review.submit::${c.platform ?? ""}`;
  }
  if (c.op === "upload" || c.op === "replace" || c.op === "delete" || c.op === "reorder") {
    return `${c.field}::${c.locale ?? ""}::${c.platform ?? ""}::${c.slotType ?? ""}::${c.externalMediaId ?? c.targetId ?? Math.random()}`;
  }
  return `${c.field}::${c.locale ?? ""}::${c.platform ?? ""}::${c.track ?? ""}::${c.targetId ?? ""}`;
}

async function requireAppRole(
  ctx: QueryCtx,
  appId: Id<"apps">,
  userId: Id<"users">,
  minRole: "read" | "write" | "owner",
): Promise<Doc<"apps">> {
  const app = await ctx.db.get("apps", appId);
  ensure(app, "App not found.", 404);
  ensure(app.state.kind !== "deleting", "App is being deleted.", 409);
  const access = await resolveAppAccess(ctx, app, userId);
  const allowed =
    minRole === "owner"
      ? access.kind === "owner"
      : minRole === "write"
        ? access.kind === "owner" || access.kind === "write"
        : access.kind === "owner" || access.kind === "write" || access.kind === "read";
  ensure(allowed, "You do not have permission to access publishing for this app.", 403);
  return app;
}

type SubmissionMutCtx = JobCtx<DataModel> &
  InternalCtx & {
    db: {
      query: QueryCtx["db"]["query"];
      insert: (
        table: "publishEvents",
        doc: Omit<Doc<"publishEvents">, "_id" | "_creationTime">,
      ) => Promise<Id<"publishEvents">>;
      patch: (
        table: "publishSubmissions",
        id: Id<"publishSubmissions">,
        value: { label?: string; updatedAt?: number },
      ) => Promise<void>;
    };
  };

async function upsertSubmissionStatus(
  ctx: SubmissionMutCtx,
  params: {
    appId: Id<"apps">;
    store: StoreKind;
    targetKey: string;
    subjectType: Infer<typeof publishSubjectType>;
    label: string;
    status: "submitted" | "reviewing" | "approved" | "rolling_out" | "live" | "rejected";
    rawStoreState?: string;
    rolloutPercent?: number;
    reason?: string;
    source: Infer<typeof publishEventSource>;
    title?: string;
    body?: string;
    externalEventId?: string;
    logIfUnchanged: boolean;
    resetIfCommitted?: boolean;
  },
): Promise<Id<"publishSubmissions">> {
  const now = Date.now();
  const existing = await ctx.db
    .query("publishSubmissions")
    .withIndex("by_app_store_target", (q) =>
      q.eq("appId", params.appId).eq("store", params.store).eq("targetKey", params.targetKey),
    )
    .unique();

  const raw = params.rawStoreState;

  if (!existing) {
    const baseRow = {
      appId: params.appId,
      store: params.store,
      subjectType: params.subjectType,
      targetKey: params.targetKey,
      label: params.label,
      updatedAt: now,
    };
    let createdId: Id<"publishSubmissions">;
    switch (params.status) {
      case "submitted":
        createdId = (
          await publishSubmissionMachine.create(ctx, baseRow, {
            type: "START",
            ...(raw ? { rawStoreState: raw } : {}),
          })
        ).id;
        break;
      case "reviewing":
        createdId = (
          await publishSubmissionMachine.create(ctx, baseRow, {
            type: "ENTER_REVIEWING",
            ...(raw ? { rawStoreState: raw } : {}),
          })
        ).id;
        break;
      case "approved":
        createdId = (
          await publishSubmissionMachine.create(ctx, baseRow, {
            type: "MARK_APPROVED",
            ...(raw ? { rawStoreState: raw } : {}),
          })
        ).id;
        break;
      case "rolling_out":
        createdId = (
          await publishSubmissionMachine.create(ctx, baseRow, {
            type: "START_ROLLOUT",
            ...(params.rolloutPercent !== undefined
              ? { rolloutPercent: params.rolloutPercent }
              : {}),
            ...(raw ? { rawStoreState: raw } : {}),
          })
        ).id;
        break;
      case "live":
        createdId = (
          await publishSubmissionMachine.create(ctx, baseRow, {
            type: "MARK_LIVE",
            ...(raw ? { rawStoreState: raw } : {}),
          })
        ).id;
        break;
      case "rejected":
        createdId = (
          await publishSubmissionMachine.create(ctx, baseRow, {
            type: "MARK_REJECTED",
            reason: params.reason ?? "Rejected by store review.",
            ...(raw ? { rawStoreState: raw } : {}),
          })
        ).id;
        break;
    }

    await ctx.db.insert("publishEvents", {
      appId: params.appId,
      store: params.store,
      submissionId: createdId,
      ...(params.externalEventId ? { externalEventId: params.externalEventId } : {}),
      kind: params.source === "resend_email" ? "email" : "status",
      status: params.status,
      title: params.title ?? `${params.label}: ${params.status}`,
      ...(params.body ? { body: params.body } : {}),
      source: params.source,
      createdAt: now,
    });
    return createdId;
  }

  let transitioned = false;
  if (existing.state.kind !== params.status) {
    if (
      params.status === "submitted" &&
      (existing.state.kind === "rejected" ||
        (params.resetIfCommitted &&
          (existing.state.kind === "approved" || existing.state.kind === "reviewing")))
    ) {
      transitioned =
        (
          await publishSubmissionMachine.trySend(ctx, existing._id, {
            type: "RESUBMIT",
            ...(raw ? { rawStoreState: raw } : {}),
          })
        ).status === "done";
    } else {
      switch (params.status) {
        case "submitted":
          break;
        case "reviewing":
          transitioned =
            (
              await publishSubmissionMachine.trySend(ctx, existing._id, {
                type: "ENTER_REVIEWING",
                ...(raw ? { rawStoreState: raw } : {}),
              })
            ).status === "done";
          break;
        case "approved":
          transitioned =
            (
              await publishSubmissionMachine.trySend(ctx, existing._id, {
                type: "MARK_APPROVED",
                ...(raw ? { rawStoreState: raw } : {}),
              })
            ).status === "done";
          break;
        case "rolling_out":
          transitioned =
            (
              await publishSubmissionMachine.trySend(ctx, existing._id, {
                type: "START_ROLLOUT",
                ...(params.rolloutPercent !== undefined
                  ? { rolloutPercent: params.rolloutPercent }
                  : {}),
                ...(raw ? { rawStoreState: raw } : {}),
              })
            ).status === "done";
          break;
        case "live":
          transitioned =
            (
              await publishSubmissionMachine.trySend(ctx, existing._id, {
                type: "MARK_LIVE",
                ...(raw ? { rawStoreState: raw } : {}),
              })
            ).status === "done";
          break;
        case "rejected":
          transitioned =
            (
              await publishSubmissionMachine.trySend(ctx, existing._id, {
                type: "MARK_REJECTED",
                reason: params.reason ?? "Rejected by store review.",
                ...(raw ? { rawStoreState: raw } : {}),
              })
            ).status === "done";
          break;
      }
    }
  } else if (params.status === "rolling_out" && params.rolloutPercent !== undefined) {
    transitioned =
      (
        await publishSubmissionMachine.trySend(ctx, existing._id, {
          type: "START_ROLLOUT",
          rolloutPercent: params.rolloutPercent,
          ...(raw ? { rawStoreState: raw } : {}),
        })
      ).status === "done";
  }

  if (transitioned || existing.label !== params.label) {
    await ctx.db.patch("publishSubmissions", existing._id, {
      label: params.label,
      updatedAt: now,
    });
  }

  if (transitioned || params.logIfUnchanged) {
    await ctx.db.insert("publishEvents", {
      appId: params.appId,
      store: params.store,
      submissionId: existing._id,
      ...(params.externalEventId ? { externalEventId: params.externalEventId } : {}),
      kind: params.source === "resend_email" ? "email" : "status",
      status: params.status,
      title: params.title ?? `${params.label}: ${params.status}`,
      ...(params.body ? { body: params.body } : {}),
      source: params.source,
      createdAt: now,
    });
  }

  return existing._id;
}

// ──────────────────────────────────────────────────────────────────────────
// Internal context queries & mutations used by Node actions and webhooks
// ──────────────────────────────────────────────────────────────────────────

export const loadContextInternal = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(
    v.object({
      accessRole: v.union(v.literal("owner"), v.literal("write")),
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      appConn: v.union(schema.doc("appConnections"), v.null()),
      stores: v.array(schema.doc("publishStores")),
      drafts: v.array(schema.doc("publishDrafts")),
      submissions: v.array(schema.doc("publishSubmissions")),
    }),
    v.null(),
  ),
  handler: async (
    ctx,
    { userId, appId },
  ): Promise<{
    accessRole: "owner" | "write";
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    stores: Doc<"publishStores">[];
    drafts: Doc<"publishDrafts">[];
    submissions: Doc<"publishSubmissions">[];
  } | null> => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.state.kind === "deleting") return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind !== "owner" && access.kind !== "write") return null;
    const accessRole = access.kind;
    const [account, appConn, stores, drafts, submissions] = await Promise.all([
      ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", app.userId))
        .unique(),
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique(),
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) => q.eq("appId", appId))
        .collect(),
      ctx.db
        .query("publishDrafts")
        .withIndex("by_app_store", (q) => q.eq("appId", appId))
        .collect(),
      ctx.db
        .query("publishSubmissions")
        .withIndex("by_app_store_target", (q) => q.eq("appId", appId))
        .collect(),
    ]);
    return { accessRole, app, account, appConn, stores, drafts, submissions };
  },
});

export const getDraftForPushInternal = internalQuery({
  args: { draftId: v.id("publishDrafts") },
  returns: v.union(
    v.object({
      draft: schema.doc("publishDrafts"),
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      appConn: v.union(schema.doc("appConnections"), v.null()),
      storeRow: v.union(schema.doc("publishStores"), v.null()),
    }),
    v.null(),
  ),
  handler: async (
    ctx,
    { draftId },
  ): Promise<{
    draft: Doc<"publishDrafts">;
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    storeRow: Doc<"publishStores"> | null;
  } | null> => {
    const draft = await ctx.db.get("publishDrafts", draftId);
    if (!draft) return null;
    const app = await ctx.db.get("apps", draft.appId);
    if (!app || app.state.kind === "deleting") return null;
    const [account, appConn, storeRow] = await Promise.all([
      ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", app.userId))
        .unique(),
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", draft.appId))
        .unique(),
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) => q.eq("appId", draft.appId).eq("store", draft.store))
        .unique(),
    ]);
    return { draft, app, account, appConn, storeRow };
  },
});

export const getSubmissionForPollInternal = internalQuery({
  args: { submissionId: v.id("publishSubmissions") },
  returns: v.union(
    v.object({
      submission: schema.doc("publishSubmissions"),
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      appConn: v.union(schema.doc("appConnections"), v.null()),
      storeRow: v.union(schema.doc("publishStores"), v.null()),
    }),
    v.null(),
  ),
  handler: async (
    ctx,
    { submissionId },
  ): Promise<{
    submission: Doc<"publishSubmissions">;
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    storeRow: Doc<"publishStores"> | null;
  } | null> => {
    const submission = await ctx.db.get("publishSubmissions", submissionId);
    if (!submission) return null;
    const app = await ctx.db.get("apps", submission.appId);
    if (!app || app.state.kind === "deleting") return null;
    const [account, appConn, storeRow] = await Promise.all([
      ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", app.userId))
        .unique(),
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", submission.appId))
        .unique(),
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) =>
          q.eq("appId", submission.appId).eq("store", submission.store),
        )
        .unique(),
    ]);
    return { submission, app, account, appConn, storeRow };
  },
});

export const findByAppleWebhookTokenInternal = internalQuery({
  args: { token: v.string() },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      appConn: schema.doc("appConnections"),
    }),
    v.null(),
  ),
  handler: async (
    ctx,
    { token },
  ): Promise<{ app: Doc<"apps">; appConn: Doc<"appConnections"> } | null> => {
    const appConn = await ctx.db
      .query("appConnections")
      .withIndex("by_appleStore_webhookToken", (q) => q.eq("appleStore.webhookToken", token))
      .first();
    if (!appConn) return null;
    const app = await ctx.db.get("apps", appConn.appId);
    return app && app.state.kind !== "deleting" ? { app, appConn } : null;
  },
});

export const findByAppleExternalIdInternal = internalQuery({
  args: { externalId: v.string() },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      appConn: schema.doc("appConnections"),
    }),
    v.null(),
  ),
  handler: async (
    ctx,
    { externalId },
  ): Promise<{ app: Doc<"apps">; appConn: Doc<"appConnections"> } | null> => {
    const appConn = await ctx.db
      .query("appConnections")
      .withIndex("by_appleStore_externalId", (q) => q.eq("appleStore.externalId", externalId))
      .first();
    if (!appConn) return null;
    const app = await ctx.db.get("apps", appConn.appId);
    return app && app.state.kind !== "deleting" ? { app, appConn } : null;
  },
});

export const findByEmailTokenInternal = internalQuery({
  args: { token: v.string() },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      appConn: schema.doc("appConnections"),
      store: publishStoreKind,
    }),
    v.null(),
  ),
  handler: async (
    ctx,
    { token },
  ): Promise<{ app: Doc<"apps">; appConn: Doc<"appConnections">; store: StoreKind } | null> => {
    const playConn = await ctx.db
      .query("appConnections")
      .withIndex("by_playStore_emailToken", (q) => q.eq("playStore.emailToken", token))
      .first();
    if (playConn) {
      const app = await ctx.db.get("apps", playConn.appId);
      if (app && app.state.kind !== "deleting") return { app, appConn: playConn, store: "play" };
    }
    const appleConn = await ctx.db
      .query("appConnections")
      .withIndex("by_appleStore_emailToken", (q) => q.eq("appleStore.emailToken", token))
      .first();
    if (appleConn) {
      const app = await ctx.db.get("apps", appleConn.appId);
      if (app && app.state.kind !== "deleting") return { app, appConn: appleConn, store: "apple" };
    }
    return null;
  },
});

export const upsertStoreStateInternal = internalMutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    identifier: v.string(),
    status: v.union(v.literal("unlinked"), v.literal("connected"), v.literal("error")),
    externalId: v.optional(v.string()),
    snapshotJson: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    appleStoreConn: v.optional(appleStoreAppConnection),
    playStoreConn: v.optional(playStoreAppConnection),
    reconcileSubmissions: v.optional(
      v.array(
        v.object({
          targetKey: v.string(),
          subjectType: publishSubjectType,
          label: v.string(),
          status: v.union(
            v.literal("submitted"),
            v.literal("reviewing"),
            v.literal("approved"),
            v.literal("rolling_out"),
            v.literal("live"),
            v.literal("rejected"),
          ),
          rawStoreState: v.optional(v.string()),
          rolloutPercent: v.optional(v.number()),
          reason: v.optional(v.string()),
          liveUnconfirmed: v.optional(v.boolean()),
        }),
      ),
    ),
    source: publishEventSource,
    eventTitle: v.optional(v.string()),
    eventBody: v.optional(v.string()),
    expectedExternalId: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const app = await ctx.db.get("apps", args.appId);
    if (!app || app.state.kind === "deleting") return false;
    const now = Date.now();

    const existingStore = await ctx.db
      .query("publishStores")
      .withIndex("by_app_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
      .unique();
    const currentVerifiedExternalId =
      existingStore?.state.kind === "connected" || existingStore?.state.kind === "error"
        ? existingStore.state.externalId
        : undefined;

    // Fence stale connect/sync writebacks (including initial connects/syncs started while unlinked,
    // where expectedExternalId is `null`): if the observed link identity changed before this operation
    // finished, ignore the stale writeback unconditionally.
    if (args.expectedExternalId !== undefined) {
      const currentObserved = currentVerifiedExternalId ?? null;
      if (currentObserved !== args.expectedExternalId) {
        return false;
      }
    }

    if (args.appleStoreConn || args.playStoreConn) {
      const existingConn = await ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", args.appId))
        .unique();
      const nextAppleStore = args.appleStoreConn
        ? {
            ...args.appleStoreConn,
            ...(args.appleStoreConn.appleAppIdSynced === undefined &&
            existingConn?.appleStore?.appleAppIdSynced
              ? { appleAppIdSynced: true }
              : {}),
          }
        : undefined;
      const patch = defined({
        appleStore: nextAppleStore,
        playStore: args.playStoreConn,
      });
      if (existingConn) await ctx.db.patch("appConnections", existingConn._id, patch);
      else await ctx.db.insert("appConnections", { appId: args.appId, ...patch });
    }

    // Relinking to a different remote store app invalidates prior dry-runs, stops in-flight pushes,
    // and reopens failed drafts so old changes cannot be retried against the new store app without dry-run.
    const relinkedToDifferentApp =
      args.status === "connected" &&
      Boolean(args.externalId) &&
      Boolean(currentVerifiedExternalId) &&
      currentVerifiedExternalId !== args.externalId;
    if (relinkedToDifferentApp) {
      const storeDrafts = await ctx.db
        .query("publishDrafts")
        .withIndex("by_app_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
        .collect();
      for (const d of storeDrafts) {
        if (d.state.kind === "draft" && d.state.dryRun) {
          await publishDraftMachine.send(ctx, d._id, { type: "EDIT" });
          await ctx.db.patch("publishDrafts", d._id, { updatedAt: now });
        } else if (d.state.kind === "pushing" && d.state.targetExternalId !== args.externalId) {
          await publishDraftMachine.send(ctx, d._id, {
            type: "FAILED",
            error: "Store link changed after submit; re-run dry-run and submit again.",
          });
          await publishDraftMachine.send(ctx, d._id, { type: "REOPEN" });
          await ctx.db.patch("publishDrafts", d._id, { updatedAt: now });
        } else if (d.state.kind === "failed" && d.state.targetExternalId !== args.externalId) {
          await publishDraftMachine.send(ctx, d._id, { type: "REOPEN" });
          await ctx.db.patch("publishDrafts", d._id, { updatedAt: now });
        }
      }
    }

    if (!existingStore) {
      if (args.status === "connected" && args.externalId && args.snapshotJson) {
        await publishStoreMachine.create(
          ctx,
          { appId: args.appId, store: args.store, updatedAt: now },
          {
            type: "CONNECT",
            identifier: args.identifier,
            externalId: args.externalId,
            snapshotJson: args.snapshotJson,
            syncedAt: now,
          },
        );
      } else {
        const created = await publishStoreMachine.create(
          ctx,
          { appId: args.appId, store: args.store, updatedAt: now },
          { type: "INIT_UNLINKED", identifier: args.identifier },
        );
        if (args.status === "error" && args.errorMessage) {
          await publishStoreMachine.send(ctx, created.id, {
            type: "SYNC_ERROR",
            errorMessage: args.errorMessage,
          });
        }
      }
    } else {
      if (args.status === "connected" && args.externalId && args.snapshotJson) {
        await publishStoreMachine.send(ctx, existingStore._id, {
          type: "CONNECT",
          identifier: args.identifier,
          externalId: args.externalId,
          snapshotJson: args.snapshotJson,
          syncedAt: now,
        });
      } else if (args.status === "error") {
        await publishStoreMachine.send(ctx, existingStore._id, {
          type: "SYNC_ERROR",
          errorMessage: args.errorMessage ?? "Store sync failed.",
        });
      } else if (existingStore.state.kind !== "unlinked") {
        await publishStoreMachine.send(ctx, existingStore._id, { type: "UNLINK" });
      } else {
        await publishStoreMachine.send(ctx, existingStore._id, {
          type: "INIT_UNLINKED",
          identifier: args.identifier,
        });
      }
      await ctx.db.patch("publishStores", existingStore._id, { updatedAt: now });
    }

    for (const sub of args.reconcileSubmissions ?? []) {
      if (sub.status === "live" && sub.liveUnconfirmed) {
        const existingSub = await ctx.db
          .query("publishSubmissions")
          .withIndex("by_app_store_target", (q) =>
            q.eq("appId", args.appId).eq("store", args.store).eq("targetKey", sub.targetKey),
          )
          .unique();
        if (existingSub && existingSub.state.kind !== "live") {
          // Never promote a known pending submission to terminal `live` when Google Play
          // Developer Reporting did not confirm it as serving (e.g. empty or failed report).
          continue;
        }
      }
      await upsertSubmissionStatus(ctx, {
        appId: args.appId,
        store: args.store,
        targetKey: sub.targetKey,
        subjectType: sub.subjectType,
        label: sub.label,
        status: sub.status,
        rawStoreState: sub.rawStoreState,
        rolloutPercent: sub.rolloutPercent,
        reason: sub.reason,
        source: args.source,
        logIfUnchanged: false,
      });
    }

    if (args.eventTitle) {
      await ctx.db.insert("publishEvents", {
        appId: args.appId,
        store: args.store,
        kind: args.status === "error" ? "error" : "status",
        status: args.status,
        title: args.eventTitle,
        ...(args.eventBody ? { body: args.eventBody } : {}),
        source: args.source,
        createdAt: now,
      });
    }
    return true;
  },
});

export const recordDryRunInternal = internalMutation({
  args: {
    draftId: v.id("publishDrafts"),
    dryRun: publishDryRunSummary,
    source: publishEventSource,
  },
  returns: v.null(),
  handler: async (ctx, { draftId, dryRun, source }): Promise<null> => {
    const draft = await ctx.db.get("publishDrafts", draftId);
    if (!draft || draft.state.kind !== "draft") return null;
    const app = await ctx.db.get("apps", draft.appId);
    if (!app || app.state.kind === "deleting") return null;
    await publishDraftMachine.send(ctx, draftId, { type: "RECORD_DRY_RUN", dryRun });
    await ctx.db.patch("publishDrafts", draftId, { updatedAt: Date.now() });
    await ctx.db.insert("publishEvents", {
      appId: draft.appId,
      store: draft.store,
      draftId,
      kind: "dry_run",
      status: dryRun.ok ? "passed" : "failed",
      title: dryRun.ok
        ? `Dry run passed (${draft.changes.length} staged change${draft.changes.length === 1 ? "" : "s"})`
        : `Dry run found ${dryRun.issues.filter((i) => i.severity === "error").length} error(s)`,
      body: dryRun.issues.length
        ? dryRun.issues.map((i) => `[${i.severity}] ${i.fieldKey}: ${i.message}`).join("\n")
        : undefined,
      source,
      createdAt: Date.now(),
    });
    return null;
  },
});

export const recordPushOutcomeInternal = internalMutation({
  args: {
    draftId: v.id("publishDrafts"),
    attemptId: v.string(),
    ok: v.boolean(),
    summary: v.string(),
    error: v.optional(v.string()),
    remainingChangeIndices: v.optional(v.array(v.number())),
    appendChanges: v.optional(v.array(publishChangeOp)),
    submission: v.optional(
      v.object({
        targetKey: v.string(),
        subjectType: publishSubjectType,
        label: v.string(),
        status: v.union(
          v.literal("submitted"),
          v.literal("reviewing"),
          v.literal("approved"),
          v.literal("rolling_out"),
          v.literal("live"),
          v.literal("rejected"),
        ),
        rawStoreState: v.optional(v.string()),
      }),
    ),
    extraSubmissions: v.optional(
      v.array(
        v.object({
          targetKey: v.string(),
          subjectType: publishSubjectType,
          label: v.string(),
          status: v.union(
            v.literal("submitted"),
            v.literal("reviewing"),
            v.literal("approved"),
            v.literal("rolling_out"),
            v.literal("live"),
            v.literal("rejected"),
          ),
          rawStoreState: v.optional(v.string()),
        }),
      ),
    ),
    reviewSubmissionError: v.optional(v.string()),
    source: publishEventSource,
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const draft = await ctx.db.get("publishDrafts", args.draftId);
    if (!draft || draft.state.kind !== "pushing" || draft.state.attemptId !== args.attemptId) {
      return null;
    }
    const app = await ctx.db.get("apps", draft.appId);
    if (!app || app.state.kind === "deleting") return null;
    const now = Date.now();

    const recordPushSubmission = async (
      sub: NonNullable<typeof args.submission>,
    ): Promise<Id<"publishSubmissions">> => {
      let targetKey = sub.targetKey;
      let label = sub.label;

      // When pushing a new Play change (e.g. `track.releaseNotes` or mixed listing + track update)
      // against a track release whose canonical `play:track:*` row is ALREADY terminal `live`,
      // reuse any already-active review cycle for that same track/build (avoiding duplicate rows
      // on repeat edits before review finishes), or allocate a fresh draft-scoped key so the new
      // review cycle stays active (`submitted`) and pending changes remain visible in preview.
      if (draft.store === "play" && sub.status !== "live" && targetKey.startsWith("play:track:")) {
        const existing = await ctx.db
          .query("publishSubmissions")
          .withIndex("by_app_store_target", (q) =>
            q.eq("appId", draft.appId).eq("store", draft.store).eq("targetKey", targetKey),
          )
          .unique();
        if (existing?.state.kind === "live") {
          const trackSuffix = targetKey.slice("play:track:".length);
          const allPlaySubs = await ctx.db
            .query("publishSubmissions")
            .withIndex("by_app_store_target", (q) =>
              q.eq("appId", draft.appId).eq("store", draft.store),
            )
            .collect();
          const activeTrackCycle = allPlaySubs
            .filter((s) => {
              if (s.state.kind === "live" || !s.targetKey.startsWith("play:draft:")) return false;
              const rest = s.targetKey.slice("play:draft:".length);
              const sep = rest.indexOf(":");
              return sep !== -1 && rest.slice(sep + 1) === trackSuffix;
            })
            .sort((a, b) => b.updatedAt - a.updatedAt)[0];
          targetKey = activeTrackCycle
            ? activeTrackCycle.targetKey
            : `play:draft:${draft._id}:${trackSuffix}`;
        }
      }

      // When pushing a Play listing-only draft while another active Play submission already carries
      // any of the same version tokens (e.g. an unserved `completed` production track or rolling-out
      // release still in review), keep the listing submission unversioned so inbound versioned Play
      // emails match the active release cleanly instead of colliding.
      const labelTokens = extractVersionTokens(label);
      if (
        draft.store === "play" &&
        sub.subjectType === "listing_update" &&
        targetKey.startsWith("play:draft:") &&
        labelTokens.length > 0
      ) {
        const existingSubs = await ctx.db
          .query("publishSubmissions")
          .withIndex("by_app_store_target", (q) =>
            q.eq("appId", draft.appId).eq("store", draft.store),
          )
          .collect();
        const hasConflictingActiveSub = existingSubs.some(
          (s) =>
            s.state.kind !== "live" &&
            s.targetKey !== targetKey &&
            labelTokens.some(
              (tok) =>
                containsExactVersionToken(s.label, tok) ||
                containsExactVersionToken(s.targetKey, tok),
            ),
        );
        if (hasConflictingActiveSub) {
          label = "Google Play listing update";
        }
      }

      const isNewCommit =
        draft.store === "play" || !draft.changes.every((c) => c.field === "review.submit");
      return upsertSubmissionStatus(ctx, {
        appId: draft.appId,
        store: draft.store,
        targetKey,
        subjectType: sub.subjectType,
        label,
        status: sub.status,
        rawStoreState: sub.rawStoreState,
        source: args.source,
        title: args.summary,
        logIfUnchanged: true,
        resetIfCommitted: isNewCommit,
      });
    };

    const recordExtras = async () => {
      for (const extra of args.extraSubmissions ?? []) {
        await recordPushSubmission(extra);
      }
    };

    if (!args.ok) {
      // If some changes succeeded before a partial failure/locked-version stop, record those submissions
      // and retain only the unapplied/failed changes on the failed draft for clean retry/reopen.
      if (args.submission) {
        await recordPushSubmission(args.submission);
      }
      await recordExtras();
      if (args.remainingChangeIndices !== undefined || (args.appendChanges?.length ?? 0) > 0) {
        const keep = new Set(args.remainingChangeIndices ?? []);
        const droppedMedia: Id<"_storage">[] = [];
        const remaining = draft.changes.filter((c, idx) => {
          if (keep.has(idx)) return true;
          if (c.mediaStorageId) droppedMedia.push(c.mediaStorageId);
          return false;
        });
        const merged = new Map<string, Infer<typeof publishChangeOp>>();
        for (const c of remaining) merged.set(changeIdentityKey(c), c);
        for (const c of args.appendChanges ?? []) merged.set(changeIdentityKey(c), c);
        const nextChanges = [...merged.values()];
        if (nextChanges.length > 0) {
          await ctx.db.patch("publishDrafts", args.draftId, { changes: nextChanges });
          if (droppedMedia.length > 0) {
            await cleanupUnreferencedDraftMedia(ctx, draft.appId, droppedMedia, new Set());
          }
        }
      }
      await publishDraftMachine.send(ctx, args.draftId, {
        type: "FAILED",
        error: args.error ?? args.summary,
      });
      await ctx.db.patch("publishDrafts", args.draftId, { updatedAt: now });
      await ctx.db.insert("publishEvents", {
        appId: draft.appId,
        store: draft.store,
        draftId: args.draftId,
        kind: "error",
        status: "failed",
        title: `Submission failed for ${draft.store === "apple" ? "App Store" : "Google Play"}`,
        body: args.error ?? args.summary,
        source: args.source,
        createdAt: now,
      });
      return null;
    }

    let submissionId: Id<"publishSubmissions"> | undefined;
    if (args.submission) {
      submissionId = await recordPushSubmission(args.submission);
    }
    await recordExtras();
    if (!args.submission && !args.extraSubmissions?.length) {
      await ctx.db.insert("publishEvents", {
        appId: draft.appId,
        store: draft.store,
        draftId: args.draftId,
        kind: args.reviewSubmissionError ? "error" : "status",
        status: args.reviewSubmissionError ? "review_failed" : "pushed",
        title: args.summary,
        ...(args.reviewSubmissionError ? { body: args.reviewSubmissionError } : {}),
        source: args.source,
        createdAt: now,
      });
    } else if (args.reviewSubmissionError) {
      await ctx.db.insert("publishEvents", {
        appId: draft.appId,
        store: draft.store,
        draftId: args.draftId,
        ...(submissionId ? { submissionId } : {}),
        kind: "error",
        status: "review_failed",
        title: "Changes saved, but Apple App Review submission failed",
        body: args.reviewSubmissionError,
        source: args.source,
        createdAt: now,
      });
    }

    await publishDraftMachine.send(ctx, args.draftId, {
      type: "SUCCEEDED",
      ...(submissionId ? { submissionId } : {}),
      summary: args.summary,
    });
    await ctx.db.patch("publishDrafts", args.draftId, { updatedAt: now });
    return null;
  },
});

export const recordSubmissionUpdateInternal = internalMutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    targetKey: v.optional(v.string()),
    subjectType: v.optional(publishSubjectType),
    label: v.optional(v.string()),
    status: v.optional(
      v.union(
        v.literal("submitted"),
        v.literal("reviewing"),
        v.literal("approved"),
        v.literal("rolling_out"),
        v.literal("live"),
        v.literal("rejected"),
      ),
    ),
    rawStoreState: v.optional(v.string()),
    rolloutPercent: v.optional(v.number()),
    reason: v.optional(v.string()),
    title: v.string(),
    body: v.optional(v.string()),
    source: publishEventSource,
    managedPublishingDetected: v.optional(v.boolean()),
    externalEventId: v.optional(v.string()),
    versionHint: v.optional(v.string()),
    packageHint: v.optional(v.string()),
    deferLivePoll: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const app = await ctx.db.get("apps", args.appId);
    if (!app || app.state.kind === "deleting") return null;
    const now = Date.now();

    // Atomic provider event deduplication so re-delivered Resend/Apple webhooks never advance a second release.
    if (args.externalEventId) {
      const dup = await ctx.db
        .query("publishEvents")
        .withIndex("by_app_externalEventId", (q) =>
          q.eq("appId", args.appId).eq("externalEventId", args.externalEventId),
        )
        .first();
      if (dup) return null;
    }

    const appConn = await ctx.db
      .query("appConnections")
      .withIndex("by_appId", (q) => q.eq("appId", args.appId))
      .unique();

    // Check Play package mismatch BEFORE any mutation (including managedPublishingDetected)
    // so emails referencing another package never alter this app's policy or release state.
    const playPackageMismatch = Boolean(
      args.store === "play" &&
      args.packageHint &&
      appConn?.playStore?.packageName &&
      args.packageHint.toLowerCase() !== appConn.playStore.packageName.toLowerCase(),
    );

    if (!playPackageMismatch && args.store === "play" && args.managedPublishingDetected) {
      if (appConn?.playStore && !appConn.playStore.managedPublishingDetected) {
        await ctx.db.patch("appConnections", appConn._id, {
          playStore: { ...appConn.playStore, managedPublishingDetected: true },
        });
      }
    }

    // For Apple READY_FOR_DISTRIBUTION/READY_FOR_SALE webhooks, check phased release state via API
    // before marking terminal `live` so active phased releases stay `rolling_out`.
    if (args.deferLivePoll && args.targetKey) {
      const existingSub = await ctx.db
        .query("publishSubmissions")
        .withIndex("by_app_store_target", (q) =>
          q.eq("appId", args.appId).eq("store", args.store).eq("targetKey", args.targetKey!),
        )
        .unique();
      const subId = existingSub
        ? existingSub._id
        : await upsertSubmissionStatus(ctx, {
            appId: args.appId,
            store: args.store,
            targetKey: args.targetKey,
            subjectType: args.subjectType ?? "app_version",
            label: args.label ?? args.targetKey,
            status: "approved",
            rawStoreState: args.rawStoreState,
            source: args.source,
            title: args.title,
            body: args.body,
            externalEventId: args.externalEventId,
            logIfUnchanged: true,
          });
      if (existingSub) {
        await ctx.db.insert("publishEvents", {
          appId: args.appId,
          store: args.store,
          submissionId: existingSub._id,
          ...(args.externalEventId ? { externalEventId: args.externalEventId } : {}),
          kind: "status",
          status: existingSub.state.kind,
          title: args.title,
          ...(args.body ? { body: args.body } : {}),
          source: args.source,
          createdAt: now,
        });
      }
      if (!existingSub || existingSub.state.kind !== "live") {
        await ctx.scheduler.runAfter(0, internal.publish.actions.pollSubmission, {
          submissionId: subId,
        });
      }
      return null;
    }

    let effectiveStatus = playPackageMismatch ? undefined : args.status;

    if (effectiveStatus) {
      let targetKey = args.targetKey;
      let label = args.label;
      let subjectType = args.subjectType ?? "app_version";
      let matchedExistingSub: Doc<"publishSubmissions"> | undefined;
      if (!targetKey) {
        const subs = await ctx.db
          .query("publishSubmissions")
          .withIndex("by_app_store_target", (q) =>
            q.eq("appId", args.appId).eq("store", args.store),
          )
          .collect();
        const activeSubs = subs
          .filter((s) => s.state.kind !== "live")
          .sort((a, b) => b.updatedAt - a.updatedAt);

        if (activeSubs.length > 0) {
          if (args.versionHint) {
            const exactMatches = activeSubs.filter(
              (s) =>
                containsExactVersionToken(s.label, args.versionHint!) ||
                containsExactVersionToken(s.targetKey, args.versionHint!),
            );
            if (exactMatches.length === 1) {
              matchedExistingSub = exactMatches[0];
              targetKey = matchedExistingSub.targetKey;
              label = label ?? matchedExistingSub.label;
              subjectType = matchedExistingSub.subjectType;
            } else if (
              exactMatches.length === 0 &&
              activeSubs.length === 1 &&
              activeSubs[0].subjectType === "listing_update" &&
              !hasAnyVersionToken(activeSubs[0].label)
            ) {
              // Single unversioned metadata-only listing update matches Play review mail naming current serving version.
              matchedExistingSub = activeSubs[0];
              targetKey = matchedExistingSub.targetKey;
              label = label ?? matchedExistingSub.label;
              subjectType = matchedExistingSub.subjectType;
            } else {
              // Ambiguous or non-matching version hint (e.g. "1.2" vs "1.20") — record as note instead of guessing.
              effectiveStatus = undefined;
            }
          } else if (activeSubs.length === 1) {
            matchedExistingSub = activeSubs[0];
            targetKey = matchedExistingSub.targetKey;
            label = label ?? matchedExistingSub.label;
            subjectType = matchedExistingSub.subjectType;
          } else {
            // Multiple active submissions with no version hint — keep as note instead of advancing an unrelated release.
            effectiveStatus = undefined;
          }
        } else {
          // Mint a unique key when no active submission exists so future updates never collide with a terminal `live` row.
          targetKey = `${args.store}:${args.source}:${now}:${crypto.randomUUID().slice(0, 8)}`;
          label =
            label ??
            (args.versionHint
              ? `${args.store === "apple" ? "App Store" : "Google Play"} ${args.versionHint}`
              : args.store === "apple"
                ? "App Store release"
                : "Google Play release");
        }
      } else {
        matchedExistingSub =
          (await ctx.db
            .query("publishSubmissions")
            .withIndex("by_app_store_target", (q) =>
              q.eq("appId", args.appId).eq("store", args.store).eq("targetKey", targetKey!),
            )
            .unique()) ?? undefined;
      }

      // Apple "Ready for Distribution" emails must NOT prematurely end an active/paused phased rollout.
      // Log the email as a note and trigger a phase-aware Apple API poll on the matched submission.
      if (
        effectiveStatus === "live" &&
        args.store === "apple" &&
        args.source === "resend_email" &&
        matchedExistingSub &&
        (matchedExistingSub.targetKey.startsWith("apple:version:") ||
          matchedExistingSub.targetKey.startsWith("apple:submission:") ||
          matchedExistingSub.state.kind === "rolling_out")
      ) {
        await ctx.db.insert("publishEvents", {
          appId: args.appId,
          store: args.store,
          submissionId: matchedExistingSub._id,
          ...(args.externalEventId ? { externalEventId: args.externalEventId } : {}),
          kind: "email",
          status: matchedExistingSub.state.kind,
          title: args.title,
          ...(args.body ? { body: args.body } : {}),
          source: args.source,
          createdAt: now,
        });
        await ctx.scheduler.runAfter(0, internal.publish.actions.pollSubmission, {
          submissionId: matchedExistingSub._id,
        });
        return null;
      }

      if (effectiveStatus && targetKey) {
        await upsertSubmissionStatus(ctx, {
          appId: args.appId,
          store: args.store,
          targetKey,
          subjectType,
          label: label ?? targetKey,
          status: effectiveStatus,
          rawStoreState: args.rawStoreState,
          rolloutPercent: args.rolloutPercent,
          reason: args.reason,
          source: args.source,
          title: args.title,
          body: args.body,
          externalEventId: args.externalEventId,
          logIfUnchanged: true,
        });
        return null;
      }
    }

    await ctx.db.insert("publishEvents", {
      appId: args.appId,
      store: args.store,
      ...(args.externalEventId ? { externalEventId: args.externalEventId } : {}),
      kind: args.source === "resend_email" ? "email" : "status",
      title: args.title,
      ...(args.body ? { body: args.body } : {}),
      source: args.source,
      createdAt: now,
    });
    return null;
  },
});

export const acquirePlayEditLockInternal = internalMutation({
  args: {
    lockKey: v.string(),
    holder: v.string(),
    ttlMs: v.number(),
  },
  returns: v.object({ acquired: v.boolean(), retryAfterMs: v.number() }),
  handler: async (
    ctx,
    { lockKey, holder, ttlMs },
  ): Promise<{ acquired: boolean; retryAfterMs: number }> => {
    const now = Date.now();
    const existing = await ctx.db
      .query("playEditLocks")
      .withIndex("by_lockKey", (q) => q.eq("lockKey", lockKey))
      .unique();
    if (existing && existing.expiresAt > now && existing.holder !== holder) {
      return {
        acquired: false,
        retryAfterMs: Math.max(100, existing.expiresAt - now),
      };
    }
    if (existing) {
      await ctx.db.patch("playEditLocks", existing._id, {
        holder,
        expiresAt: now + ttlMs,
      });
    } else {
      await ctx.db.insert("playEditLocks", {
        lockKey,
        holder,
        expiresAt: now + ttlMs,
      });
    }
    return { acquired: true, retryAfterMs: 0 };
  },
});

export const renewPlayEditLockInternal = internalMutation({
  args: {
    lockKey: v.string(),
    holder: v.string(),
    ttlMs: v.number(),
  },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, { lockKey, holder, ttlMs }): Promise<{ ok: boolean }> => {
    const now = Date.now();
    const existing = await ctx.db
      .query("playEditLocks")
      .withIndex("by_lockKey", (q) => q.eq("lockKey", lockKey))
      .unique();
    if (!existing || existing.holder !== holder || existing.expiresAt <= now) {
      return { ok: false };
    }
    await ctx.db.patch("playEditLocks", existing._id, { expiresAt: now + ttlMs });
    return { ok: true };
  },
});

export const releasePlayEditLockInternal = internalMutation({
  args: { lockKey: v.string(), holder: v.string() },
  returns: v.null(),
  handler: async (ctx, { lockKey, holder }): Promise<null> => {
    const existing = await ctx.db
      .query("playEditLocks")
      .withIndex("by_lockKey", (q) => q.eq("lockKey", lockKey))
      .unique();
    if (existing?.holder === holder) {
      await ctx.db.delete("playEditLocks", existing._id);
    }
    return null;
  },
});

export const appendEventInternal = internalMutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    draftId: v.optional(v.id("publishDrafts")),
    submissionId: v.optional(v.id("publishSubmissions")),
    kind: publishEventKind,
    status: v.optional(v.string()),
    title: v.string(),
    body: v.optional(v.string()),
    source: publishEventSource,
  },
  returns: v.union(v.id("publishEvents"), v.null()),
  handler: async (ctx, args): Promise<Id<"publishEvents"> | null> => {
    const app = await ctx.db.get("apps", args.appId);
    if (!app || app.state.kind === "deleting") return null;
    return ctx.db.insert("publishEvents", {
      ...args,
      createdAt: Date.now(),
    });
  },
});

export const checkRateLimitInternal = internalMutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
    hasAutoApprove: v.boolean(),
    consume: v.boolean(),
  },
  returns: v.object({ ok: v.boolean(), cooldownRemainingMs: v.number() }),
  handler: async (
    ctx,
    { appId, store, hasAutoApprove, consume },
  ): Promise<{ ok: boolean; cooldownRemainingMs: number }> => {
    const key = `${appId}:${store}`;
    const submitRes = consume
      ? await storeRateLimiter.limit(ctx, "submitDraft", { key })
      : await storeRateLimiter.check(ctx, "submitDraft", { key });
    if (!submitRes.ok) {
      return { ok: false, cooldownRemainingMs: Math.max(0, Math.round(submitRes.retryAfter ?? 0)) };
    }
    if (hasAutoApprove) {
      const autoRes = consume
        ? await storeRateLimiter.limit(ctx, "autoApprovePush", { key })
        : await storeRateLimiter.check(ctx, "autoApprovePush", { key });
      if (!autoRes.ok) {
        return { ok: false, cooldownRemainingMs: Math.max(0, Math.round(autoRes.retryAfter ?? 0)) };
      }
    }
    return { ok: true, cooldownRemainingMs: 0 };
  },
});

export const checkSyncRateLimitInternal = internalMutation({
  args: {
    appId: v.id("apps"),
    store: publishStoreKind,
  },
  returns: v.object({ ok: v.boolean(), cooldownRemainingMs: v.number() }),
  handler: async (ctx, { appId, store }): Promise<{ ok: boolean; cooldownRemainingMs: number }> => {
    const res = await storeRateLimiter.limit(ctx, "syncStore", { key: `${appId}:${store}` });
    if (!res.ok) {
      return { ok: false, cooldownRemainingMs: Math.max(0, Math.round(res.retryAfter ?? 0)) };
    }
    return { ok: true, cooldownRemainingMs: 0 };
  },
});

// ──────────────────────────────────────────────────────────────────────────
// Platform-exposed functions (REST API /api/publish/* + MCP /mcp + CLI)
// ──────────────────────────────────────────────────────────────────────────

export const get = platform.internalQuery({
  platforms: true,
  description:
    "Get an app's App Store and Google Play publishing state: store snapshots, staged drafts, submissions, review status log, and preview URLs.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: publishOverview,
  handler: async (ctx, { userId, appId }): Promise<PublishOverview> => {
    // Publishing state includes store snapshots, drafts, review emails/tokens, and signed media URLs:
    // restrict strictly to owners and explicit write collaborators (never public/unlisted viewers).
    const app = await requireAppRole(ctx, appId, userId, "write");
    const [account, appConn, stores, drafts, submissions, events, iconUrl] = await Promise.all([
      ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", app.userId))
        .unique(),
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique(),
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) => q.eq("appId", appId))
        .collect(),
      ctx.db
        .query("publishDrafts")
        .withIndex("by_app_store", (q) => q.eq("appId", appId))
        .collect(),
      ctx.db
        .query("publishSubmissions")
        .withIndex("by_app_store_target", (q) => q.eq("appId", appId))
        .collect(),
      ctx.db
        .query("publishEvents")
        .withIndex("by_app_time", (q) => q.eq("appId", appId))
        .order("desc")
        .take(100),
      app.iconStorageId ? ctx.storage.getUrl(app.iconStorageId) : Promise.resolve(null),
    ]);

    const submissionById = new Map(submissions.map((s) => [s._id, s]));
    const pickActiveDraft = (store: StoreKind) => {
      const storeDrafts = drafts
        .filter((d) => d.store === store)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const active =
        storeDrafts.find((d) => d.state.kind === "pushing") ??
        storeDrafts.find((d) => d.state.kind === "draft") ??
        storeDrafts.find((d) => d.state.kind === "failed");
      if (active) return active;
      // Keep the most recently pushed draft visible while its linked submission is still in review
      // so `!` indicators and before -> after diffs remain on the preview until the update goes live.
      const pendingPushed = storeDrafts.find((d) => {
        if (d.state.kind !== "pushed" || !d.state.submissionId) return false;
        const sub = submissionById.get(d.state.submissionId);
        return Boolean(sub && sub.state.kind !== "live");
      });
      return pendingPushed ?? null;
    };

    const appleDraft = pickActiveDraft("apple");
    const playDraft = pickActiveDraft("play");

    const storageIds = new Set<Id<"_storage">>();
    for (const d of [appleDraft, playDraft]) {
      for (const c of d?.changes ?? []) {
        if (c.mediaStorageId) storageIds.add(c.mediaStorageId);
      }
    }
    const mediaUrls: Record<string, string> = {};
    await Promise.all(
      [...storageIds].map(async (sid) => {
        const url = await ctx.storage.getUrl(sid);
        if (url) mediaUrls[sid] = url;
      }),
    );

    const presentStore = (store: StoreKind) => {
      const row = stores.find((s) => s.store === store);
      if (!row) return null;
      const sanitizedState =
        row.state.kind === "connected"
          ? {
              ...row.state,
              snapshotJson:
                sanitizeSnapshotJsonForClient(store, row.state.snapshotJson) ??
                row.state.snapshotJson,
            }
          : row.state.kind === "error" && row.state.snapshotJson
            ? {
                ...row.state,
                snapshotJson: sanitizeSnapshotJsonForClient(store, row.state.snapshotJson),
              }
            : row.state;
      return { _id: row._id, store: row.store, state: sanitizedState, updatedAt: row.updatedAt };
    };
    const presentDraft = (row: Doc<"publishDrafts"> | null) =>
      row
        ? {
            _id: row._id,
            store: row.store,
            changes: row.changes.map(redactChangeForClient),
            state: row.state,
            updatedAt: row.updatedAt,
          }
        : null;

    const siteUrl = app.state.kind === "ready" ? app.state.convex.siteUrl : undefined;
    return {
      app: {
        _id: app._id,
        name: app.name,
        slug: app.state.slug,
        iconUrl,
        platforms: app.platforms,
        ...(siteUrl ? { siteUrl } : {}),
      },
      previewUrls: previewUrlsForApp(app._id),
      accountReady: {
        apple: Boolean(account?.apple),
        play: Boolean(account?.play),
      },
      appLinks: {
        apple: appConn?.appleStore
          ? {
              bundleId: appConn.appleStore.bundleId,
              ...(appConn.appleStore.externalId
                ? { externalId: appConn.appleStore.externalId }
                : {}),
              webhookActive: Boolean(appConn.appleStore.webhookId),
              ...(appConn.appleStore.webhookWarning
                ? { webhookWarning: appConn.appleStore.webhookWarning }
                : {}),
              ...(notificationEmailForToken(appConn.appleStore.emailToken)
                ? { notificationEmail: notificationEmailForToken(appConn.appleStore.emailToken) }
                : {}),
            }
          : null,
        play: appConn?.playStore
          ? {
              packageName: appConn.playStore.packageName,
              ...(appConn.playStore.managedPublishingDetected !== undefined
                ? { managedPublishingDetected: appConn.playStore.managedPublishingDetected }
                : {}),
              ...(notificationEmailForToken(appConn.playStore.emailToken)
                ? { notificationEmail: notificationEmailForToken(appConn.playStore.emailToken) }
                : {}),
            }
          : null,
      },
      stores: {
        apple: presentStore("apple"),
        play: presentStore("play"),
      },
      drafts: {
        apple: presentDraft(appleDraft),
        play: presentDraft(playDraft),
      },
      submissions: submissions
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => ({
          _id: s._id,
          store: s.store,
          subjectType: s.subjectType,
          targetKey: s.targetKey,
          label: s.label,
          state: s.state,
          updatedAt: s.updatedAt,
        })),
      events: events.map((e) => ({
        _id: e._id,
        store: e.store,
        ...(e.draftId ? { draftId: e.draftId } : {}),
        ...(e.submissionId ? { submissionId: e.submissionId } : {}),
        kind: e.kind,
        ...(e.status ? { status: e.status } : {}),
        title: e.title,
        ...(e.body ? { body: e.body } : {}),
        source: e.source,
        createdAt: e.createdAt,
      })),
      mediaUrls,
    };
  },
});

export const uploadMedia = platform.internalAction({
  platforms: true,
  description:
    "Upload and validate a PNG, JPEG, WebP, MP4, or MOV store media asset (screenshots, feature graphic, icon, or preview) for an app, returning a verified storageId and mediaUploadToken to pass to publish/stage.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    fileName: v.string(),
    mimeType: v.optional(v.string()),
    dataBase64: v.string(),
  },
  returns: uploadMediaResultView,
  handler: async (ctx, args): Promise<UploadMediaResult> => {
    // Runs in V8 (16 MiB action arg limit instead of Node's 5 MiB limit) so 10 MB store assets upload cleanly.
    const data = await ctx.runQuery(internal.publish.internal.loadContextInternal, {
      userId: args.userId,
      appId: args.appId,
    });
    if (!data) throw new ConvexError("App not found or write access denied.");

    const cleanB64 = args.dataBase64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = base64ToBytes(cleanB64);
    } catch {
      throw new ConvexError("Invalid base64 media payload.");
    }
    if (bytes.byteLength === 0) {
      throw new ConvexError("Uploaded media file is empty.");
    }
    if (bytes.byteLength > MAX_PUBLISH_MEDIA_BYTES) {
      throw new ConvexError("Uploaded media file exceeds the 10 MB limit.");
    }
    const verifiedMime = detectAllowedMediaMime(bytes);
    if (!verifiedMime) {
      throw new ConvexError(
        "Unsupported media file format. Upload a valid PNG, JPEG, WebP, MP4, or QuickTime MOV file.",
      );
    }

    const storageId = await ctx.storage.store(new Blob([bytes], { type: verifiedMime }));
    const mediaUploadToken = await sealSecret(
      data.app.userId,
      SCOPES.appPublishMedia(args.appId),
      storageId,
    );
    return {
      storageId,
      mediaUploadToken,
      mimeType: verifiedMime,
      size: bytes.byteLength,
    };
  },
});

export const stage = platform.internalMutation({
  platforms: true,
  description:
    "Stage one or more App Store or Google Play metadata/media edits locally in a draft (works before or after the app is live on the store; never submits until dry-run and submit).",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    changes: v.array(stageChangeInput),
    identifier: v.optional(v.string()),
    source: v.optional(publishEventSource),
  },
  returns: stageResultView,
  handler: async (ctx, args): Promise<StageResult> => {
    const app = await requireAppRole(ctx, args.appId, args.userId, "write");
    const isOwner = app.userId === args.userId;
    if (args.identifier?.trim() && !isOwner) {
      throw new ConvexError("Only the app owner can set or change the store identifier.");
    }
    ensure(args.changes.length > 0, "Provide at least one change to stage.", 400);
    const now = Date.now();
    const source = args.source ?? "api";

    const existingStore = await ctx.db
      .query("publishStores")
      .withIndex("by_app_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
      .unique();
    if (!existingStore) {
      const appConn = await ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", args.appId))
        .unique();
      const identifier =
        (isOwner ? args.identifier?.trim() : undefined) ||
        (args.store === "apple"
          ? (appConn?.appleStore?.bundleId ?? appConn?.applePush?.bundleId)
          : (appConn?.playStore?.packageName ?? appConn?.androidPush?.packageName)) ||
        app.state.slug;
      await publishStoreMachine.create(
        ctx,
        { appId: args.appId, store: args.store, updatedAt: now },
        { type: "INIT_UNLINKED", identifier },
      );
    }

    const snapshotJson =
      existingStore?.state.kind === "connected" || existingStore?.state.kind === "error"
        ? existingStore.state.snapshotJson
        : undefined;

    const storeDrafts = await ctx.db
      .query("publishDrafts")
      .withIndex("by_app_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
      .collect();
    const sortedDrafts = [...storeDrafts].sort((a, b) => b.updatedAt - a.updatedAt);
    const activeDraft = sortedDrafts.find((d) => d.state.kind === "draft");

    let draftId: Id<"publishDrafts">;
    let existingChanges: Array<Infer<typeof publishChangeOp>> = [];
    let reopenedFailed = false;
    if (!activeDraft) {
      const pushing = sortedDrafts.find((d) => d.state.kind === "pushing");
      ensure(!pushing, "A submission push is already in progress for this store.", 409);

      // If a failed draft exists, reopen and merge corrections into it so the user never loses
      // remaining unpushed edits or uploaded media; only purge older redundant failed drafts.
      const failedDrafts = sortedDrafts.filter((d) => d.state.kind === "failed");
      const latestFailed = failedDrafts[0];
      if (latestFailed) {
        draftId = latestFailed._id;
        existingChanges = [...latestFailed.changes];
        await publishDraftMachine.send(ctx, latestFailed._id, { type: "REOPEN" });
        reopenedFailed = true;
        if (failedDrafts.length > 1) {
          const staleMedia: Id<"_storage">[] = [];
          const staleIds = new Set<Id<"publishDrafts">>();
          for (const fd of failedDrafts.slice(1)) {
            staleIds.add(fd._id);
            for (const c of fd.changes) {
              if (c.mediaStorageId) staleMedia.push(c.mediaStorageId);
            }
            await publishDraftMachine.purge(ctx, fd._id, { force: true });
          }
          await cleanupUnreferencedDraftMedia(ctx, args.appId, staleMedia, staleIds);
        }
      } else {
        const created = await publishDraftMachine.create(
          ctx,
          { appId: args.appId, store: args.store, changes: [], updatedAt: now },
          { type: "OPEN" },
        );
        draftId = created.id;
      }
    } else {
      draftId = activeDraft._id;
      existingChanges = [...activeDraft.changes];
    }

    const byKey = new Map<string, Infer<typeof publishChangeOp>>();
    const ownedStorageIds = new Set<Id<"_storage">>();
    const supersededMediaIds: Id<"_storage">[] = [];
    for (const c of existingChanges) {
      byKey.set(changeIdentityKey(c), c);
      if (c.mediaStorageId) ownedStorageIds.add(c.mediaStorageId);
    }

    for (const input of args.changes) {
      const field = input.field.trim();
      const op = input.op ?? (input.mediaStorageId ? "upload" : "set");
      ensure(
        op !== "reorder",
        "Media reordering is not supported yet; upload or replace assets in display order instead.",
        400,
      );
      const isMediaField = field.startsWith("media.");
      ensure(
        isMediaField ? op !== "set" : op === "set",
        isMediaField
          ? `Media field "${field}" requires op="upload", "replace", or "delete".`
          : `Metadata field "${field}" only supports op="set" (received "${op}").`,
        400,
      );
      ensure(
        isMediaField || (!input.mediaStorageId && !input.externalMediaId),
        `Metadata field "${field}" cannot carry mediaStorageId or externalMediaId.`,
        400,
      );
      const spec = getFieldSpec(args.store, field);
      const isInternalReviewSubmit = args.store === "apple" && field === "review.submit";
      ensure(
        Boolean(spec) || isInternalReviewSubmit,
        `Unknown field key "${field}" for ${args.store}.`,
        400,
      );
      const platformVal = normalizeStorePlatform(args.store, input.platform);
      ensure(
        platformVal !== null,
        `Invalid ${args.store} platform "${input.platform ?? ""}". Expected ${args.store === "apple" ? "IOS, MAC_OS, TV_OS, or VISION_OS" : "ANDROID"}.`,
        400,
      );

      if (input.mediaStorageId) {
        if (!ownedStorageIds.has(input.mediaStorageId)) {
          const verifiedId = input.mediaUploadToken
            ? await unsealSecret(
                app.userId,
                SCOPES.appPublishMedia(args.appId),
                input.mediaUploadToken,
              )
            : null;
          ensure(
            verifiedId === input.mediaStorageId,
            "Unverified mediaStorageId. Upload media via publish/uploadMedia for this app first.",
            403,
          );
        }
        const blobMeta = await ctx.db.system.get("_storage", input.mediaStorageId);
        ensure(
          Boolean(blobMeta),
          "Uploaded media blob no longer exists; upload again via publish/uploadMedia.",
          400,
        );
      }

      const locale = input.locale ?? (spec?.localized ? "en-US" : undefined);
      const isSecret = isSecretPublishField(field);
      let storedAfter = input.after;
      if (isSecret && op === "set" && input.after !== undefined) {
        const secretIssues = validateFieldValue({
          store: args.store,
          fieldKey: field,
          value: input.after,
          locale,
        }).filter((i) => i.severity === "error");
        ensure(
          secretIssues.length === 0,
          secretIssues[0]?.message ?? `Invalid value for ${field}.`,
          400,
        );
        storedAfter = await sealSecret(
          app.userId,
          SCOPES.appPublishDemoPassword(args.appId),
          input.after,
        );
      }

      const before =
        op === "set" && !isSecret
          ? extractLiveFieldValue({
              store: args.store,
              snapshotJson,
              field,
              locale,
              platform: platformVal,
              track: input.track,
            })
          : undefined;
      const normalized: Infer<typeof publishChangeOp> = {
        resource: input.resource?.trim() || inferResourceForField(field),
        field,
        ...(locale ? { locale } : {}),
        platform: platformVal,
        ...(input.track ? { track: input.track } : {}),
        ...(input.targetId ? { targetId: input.targetId } : {}),
        op,
        ...(before !== undefined ? { before } : {}),
        ...(storedAfter !== undefined ? { after: storedAfter } : {}),
        ...(input.slotType ? { slotType: input.slotType } : {}),
        ...(input.mediaStorageId ? { mediaStorageId: input.mediaStorageId } : {}),
        ...(input.mediaFileName ? { mediaFileName: input.mediaFileName } : {}),
        ...(input.mediaMimeType ? { mediaMimeType: input.mediaMimeType } : {}),
        ...(input.externalMediaId ? { externalMediaId: input.externalMediaId } : {}),
      };
      const key = changeIdentityKey(normalized);
      const prev = byKey.get(key);
      if (prev?.mediaStorageId && prev.mediaStorageId !== normalized.mediaStorageId) {
        supersededMediaIds.push(prev.mediaStorageId);
      }
      if (op === "set" && !isSecret && before !== undefined && normalized.after === before) {
        byKey.delete(key);
      } else {
        byKey.set(key, normalized);
      }
    }

    const nextChanges = [...byKey.values()];
    await ctx.db.patch("publishDrafts", draftId, { changes: nextChanges, updatedAt: now });
    if (supersededMediaIds.length > 0) {
      await cleanupUnreferencedDraftMedia(ctx, args.appId, supersededMediaIds, new Set());
    }
    if (!reopenedFailed) {
      await publishDraftMachine.send(ctx, draftId, { type: "EDIT" });
    }
    const updated = await ctx.db.get("publishDrafts", draftId);
    const revision = updated?.state.kind === "draft" ? updated.state.revision : 1;

    const fieldSummary = args.changes
      .map((c) => c.field)
      .slice(0, 5)
      .join(", ");
    await ctx.db.insert("publishEvents", {
      appId: args.appId,
      store: args.store,
      draftId,
      kind: "edit",
      status: "draft",
      title: `Staged ${args.changes.length} change${args.changes.length === 1 ? "" : "s"} (${fieldSummary}${args.changes.length > 5 ? "…" : ""})`,
      source,
      createdAt: now,
    });

    const urls = previewUrlsForApp(args.appId);
    return {
      draftId,
      revision,
      stagedCount: nextChanges.length,
      previewUrl: args.store === "apple" ? urls.appStore : urls.playStore,
    };
  },
});

export const connect = platform.internalAction({
  platforms: true,
  description:
    "Connect this app to Apple App Store Connect (by bundleId) or Google Play (by packageName), register webhooks/email tokens on appConnections, and sync live store state.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    identifier: v.optional(v.string()),
  },
  returns: connectResultView,
  handler: async (ctx, args): Promise<ConnectResult> =>
    ctx.runAction(internal.publish.actions.connectStoreNode, args),
});

export const sync = platform.internalAction({
  platforms: true,
  description:
    "Refresh live Apple App Store 4.6.1 and/or Google Play v3 snapshots and reconcile active submissions.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: v.optional(publishStoreKind),
  },
  returns: syncResultView,
  handler: async (ctx, args): Promise<SyncResult> =>
    ctx.runAction(internal.publish.actions.syncStoreNode, args),
});

export const dryRun = platform.internalAction({
  platforms: true,
  description:
    "Validate staged changes before submitting (character limits, URLs, cross-store rules, rate-limit cooldown, and optional Google Play edits.validate). Must pass before submit.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    remoteValidate: v.optional(v.boolean()),
    source: v.optional(publishEventSource),
  },
  returns: dryRunResultView,
  handler: async (ctx, args): Promise<DryRunResult> =>
    ctx.runAction(internal.publish.actions.dryRunNode, args),
});

export const submit = platform.internalMutation({
  platforms: true,
  description:
    "Submit a dry-run-validated publishing draft to Apple App Store Connect 4.6.1 or Google Play API v3.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    expectedRevision: v.optional(v.number()),
    submitForReview: v.optional(v.boolean()),
    createNewVersionString: v.optional(v.string()),
    attachBuildId: v.optional(v.string()),
    changesNotSentForReview: v.optional(v.boolean()),
  },
  returns: submitResultView,
  handler: async (ctx, args): Promise<SubmitResult> => {
    await requireAppRole(ctx, args.appId, args.userId, "write");
    const [storeRow, appConn] = await Promise.all([
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
        .unique(),
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", args.appId))
        .unique(),
    ]);
    const verifiedStoreExternalId =
      storeRow &&
      (storeRow.state.kind === "connected" ||
        (storeRow.state.kind === "error" && Boolean(storeRow.state.externalId)))
        ? storeRow.state.externalId
        : undefined;
    const connBoundId =
      args.store === "apple" ? appConn?.appleStore?.externalId : appConn?.playStore?.packageName;
    ensure(
      verifiedStoreExternalId && (!connBoundId || connBoundId === verifiedStoreExternalId),
      args.store === "apple"
        ? "This app is not yet connected to a verified App Store Connect app. Create the app in App Store Connect first (see /docs/publishing) and run `disposabl publish connect --store apple`."
        : "This app is not yet connected to a verified Google Play package. Create the app in Play Console first (see /docs/publishing) and run `disposabl publish connect --store play`.",
      400,
    );

    const drafts = await ctx.db
      .query("publishDrafts")
      .withIndex("by_app_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
      .collect();
    ensure(
      !drafts.some((d) => d.state.kind === "pushing"),
      "A submission push is already in progress for this store.",
      409,
    );
    const sorted = drafts.sort((a, b) => b.updatedAt - a.updatedAt);
    const draft =
      sorted.find((d) => d.state.kind === "draft") ?? sorted.find((d) => d.state.kind === "failed");
    ensure(draft, "No staged publishing draft found for this store.", 404);
    ensure(draft.changes.length > 0, "Draft has no staged changes to submit.", 400);

    // Ensure every staged upload/replace still points to an existing storage blob before queueing a push.
    for (const c of draft.changes) {
      if (c.op === "upload" || c.op === "replace") {
        ensure(
          Boolean(c.mediaStorageId),
          `Staged media change (${c.field}) is missing its uploaded blob; stage media again.`,
          400,
        );
        const blobMeta = await ctx.db.system.get("_storage", c.mediaStorageId!);
        ensure(
          Boolean(blobMeta),
          `Uploaded media blob for ${c.mediaFileName ?? c.field} no longer exists; re-upload and re-stage it.`,
          400,
        );
      }
    }

    if (args.store === "apple" && args.attachBuildId) {
      const platformsInDraft = new Set(
        draft.changes
          .filter(
            (c) =>
              !c.field.startsWith("app.") &&
              !c.field.startsWith("appInfo.") &&
              !c.field.startsWith("appInfoLocalization.") &&
              c.field !== "ageRating.declaration",
          )
          .map((c) => c.platform ?? "IOS"),
      );
      ensure(
        platformsInDraft.size <= 1,
        "attachBuildId is platform-specific; submit each Apple platform separately when attaching a build.",
        400,
      );
    }

    const currentRevision = draft.state.revision;
    if (args.expectedRevision !== undefined && currentRevision !== args.expectedRevision) {
      throw new ConvexError(
        `Draft changed since last check (expected revision ${args.expectedRevision}, current is ${currentRevision}). Review and dry-run again before submitting.`,
      );
    }

    if (draft.state.kind === "draft") {
      if (
        !draft.state.dryRun ||
        !draft.state.dryRun.ok ||
        draft.state.dryRun.revision !== draft.state.revision
      ) {
        throw new ConvexError(
          "Dry-run validation must pass on the latest staged changes before submitting. Run `disposabl publish dry-run` first.",
        );
      }
      if (
        draft.state.dryRun.targetExternalId &&
        draft.state.dryRun.targetExternalId !== verifiedStoreExternalId
      ) {
        throw new ConvexError(
          "Store link changed since dry-run validation; run `disposabl publish dry-run` again before submitting.",
        );
      }
    } else if (draft.state.kind === "failed") {
      if (
        !draft.state.targetExternalId ||
        draft.state.targetExternalId !== verifiedStoreExternalId
      ) {
        throw new ConvexError(
          "Store link changed since the failed push; reopen the draft and run `disposabl publish dry-run` again before submitting.",
        );
      }
    }

    const hasAutoApprove = draft.changes.some(
      (c) =>
        classifyChangePolicy({ store: args.store, fieldKey: c.field }).policy === "auto_approve",
    );
    const key = `${args.appId}:${args.store}`;
    const submitRl = await storeRateLimiter.limit(ctx, "submitDraft", { key });
    ensure(
      submitRl.ok,
      `Store submission rate limit reached. Retry in ${Math.ceil((submitRl.retryAfter ?? 0) / 1000)}s.`,
      429,
    );
    if (hasAutoApprove) {
      const autoRl = await storeRateLimiter.limit(ctx, "autoApprovePush", { key });
      ensure(
        autoRl.ok,
        `Auto-approve cooldown active to avoid store abuse flags. Retry in ${Math.ceil((autoRl.retryAfter ?? 0) / 1000)}s.`,
        429,
      );
    }

    const submitPayload = {
      targetExternalId: verifiedStoreExternalId,
      submitForReview: Boolean(args.submitForReview),
      ...(args.createNewVersionString
        ? { createNewVersionString: args.createNewVersionString }
        : {}),
      ...(args.attachBuildId ? { attachBuildId: args.attachBuildId } : {}),
      ...(args.changesNotSentForReview !== undefined
        ? { changesNotSentForReview: args.changesNotSentForReview }
        : {}),
    };

    if (draft.state.kind === "failed") {
      await publishDraftMachine.send(ctx, draft._id, { type: "RETRY", ...submitPayload });
    } else {
      await publishDraftMachine.send(ctx, draft._id, { type: "SUBMIT", ...submitPayload });
    }
    await ctx.db.patch("publishDrafts", draft._id, { updatedAt: Date.now() });

    const urls = previewUrlsForApp(args.appId);
    return {
      draftId: draft._id,
      status: "pushing",
      previewUrl: args.store === "apple" ? urls.appStore : urls.playStore,
    };
  },
});

export const discard = platform.internalMutation({
  platforms: true,
  description: "Discard an unsubmitted publishing draft, or reopen a failed draft for editing.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    reopen: v.optional(v.boolean()),
  },
  returns: discardResultView,
  handler: async (ctx, { userId, appId, store, reopen }): Promise<DiscardResult> => {
    await requireAppRole(ctx, appId, userId, "write");
    const drafts = await ctx.db
      .query("publishDrafts")
      .withIndex("by_app_store", (q) => q.eq("appId", appId).eq("store", store))
      .collect();
    const target = drafts
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .find((d) => d.state.kind === "draft" || d.state.kind === "failed");
    if (!target) return { ok: true, action: "none" };

    if (reopen && target.state.kind === "failed") {
      await publishDraftMachine.send(ctx, target._id, { type: "REOPEN" });
      await ctx.db.patch("publishDrafts", target._id, { updatedAt: Date.now() });
      return { ok: true, action: "reopened" };
    }

    const mediaToClean = target.changes
      .map((c) => c.mediaStorageId)
      .filter((id): id is Id<"_storage"> => Boolean(id));
    await publishDraftMachine.purge(ctx, target._id, { force: true });
    await cleanupUnreferencedDraftMedia(ctx, appId, mediaToClean, new Set([target._id]));
    await ctx.db.insert("publishEvents", {
      appId,
      store,
      kind: "status",
      status: "discarded",
      title: `Discarded staged ${store === "apple" ? "App Store" : "Google Play"} draft`,
      source: "api",
      createdAt: Date.now(),
    });
    return { ok: true, action: "discarded" };
  },
});

export const action = platform.internalAction({
  platforms: true,
  description:
    "Run a direct store control action: Apple release_now / phased_release / cancel_submission, Google Play play_rollout, or reply_review on either store.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    storeAction: storeActionArg,
  },
  returns: v.object({ ok: v.boolean(), summary: v.string() }),
  handler: async (ctx, args): Promise<{ ok: boolean; summary: string }> =>
    ctx.runAction(internal.publish.actions.performStoreActionNode, args),
});

export const addComment = platform.internalMutation({
  platforms: true,
  description:
    "Log a review comment, Resolution Center note, or release checklist annotation into the app's publishing status log.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    body: v.string(),
    title: v.optional(v.string()),
    submissionId: v.optional(v.id("publishSubmissions")),
    draftId: v.optional(v.id("publishDrafts")),
    source: v.optional(publishEventSource),
  },
  returns: v.object({ eventId: v.id("publishEvents") }),
  handler: async (ctx, args): Promise<{ eventId: Id<"publishEvents"> }> => {
    await requireAppRole(ctx, args.appId, args.userId, "write");
    const body = args.body.trim();
    ensure(
      body.length > 0 && body.length <= 8_000,
      "Comment body must be 1–8,000 characters.",
      400,
    );
    if (args.submissionId) {
      const sub = await ctx.db.get("publishSubmissions", args.submissionId);
      ensure(
        sub && sub.appId === args.appId && sub.store === args.store,
        "Submission not found for this app and store.",
        404,
      );
    }
    if (args.draftId) {
      const draft = await ctx.db.get("publishDrafts", args.draftId);
      ensure(
        draft && draft.appId === args.appId && draft.store === args.store,
        "Draft not found for this app and store.",
        404,
      );
    }
    const eventId = await ctx.db.insert("publishEvents", {
      appId: args.appId,
      store: args.store,
      ...(args.draftId ? { draftId: args.draftId } : {}),
      ...(args.submissionId ? { submissionId: args.submissionId } : {}),
      kind: "comment",
      title: args.title?.trim() || "Review note",
      body,
      source: args.source ?? "api",
      createdAt: Date.now(),
    });
    return { eventId };
  },
});

export const checkSubmission = platform.internalAction({
  platforms: true,
  description:
    "Force an immediate status check against App Store Connect or Google Play for a submission.",
  args: {
    userId: v.id("users"),
    submissionId: v.id("publishSubmissions"),
  },
  returns: v.object({ ok: v.boolean(), message: v.string() }),
  handler: async (ctx, args): Promise<{ ok: boolean; message: string }> =>
    ctx.runAction(internal.publish.actions.checkSubmissionAuthorizedNode, args),
});
