import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx, type QueryCtx } from "../_generated/server";
import { getOwnedApp, loadAppBundle, readAppConn, upsertAppConn } from "../apps/access";
import { posthogAppView, presentPostHogApp } from "../connections/internal";
import { internalMutation, internalQuery, platform } from "../functions";
import {
  appConvex,
  removeConvexPostHogIntegrations,
  resolveDeployKey,
  syncConvexEnvVars,
  syncConvexPostHogIntegrations,
  verifyConvexToken,
} from "../lib/convex";
import {
  appOrigin,
  convexSiteOrigin,
  ensure,
  errorMessage,
  sealSecret,
  unsealSecret,
} from "../lib/core";
import { SCOPES } from "../lib/crypto";
import { primaryVerifiedDomain } from "../lib/domains";
import { appGithub, resolveGithubInstallationId, syncGithubSecrets } from "../lib/github";
import {
  configurePostHogProjectSettings,
  createPostHogProject,
  getPostHogProject,
  isValidPostHogProjectId,
  listPostHogProjects,
  resolvePostHogAccessToken,
  type PostHogConn,
  type PostHogProjectSummary,
} from "../lib/posthog";
import schema, { posthogAppConnection, posthogPendingConfig } from "../schema";
import {
  analyticsErrorCode,
  analyticsErrorView,
  posthogIntegrationsStatus,
  posthogProjectChoice,
  posthogRegion,
} from "../states";

export { analyticsErrorCode, analyticsErrorView };

export const analyticsStatusView = v.object({
  appId: v.id("apps"),
  status: v.union(
    v.literal("enabled"),
    v.literal("pending_connection"),
    v.literal("needs_attention"),
    v.literal("disabled"),
  ),
  enabled: v.boolean(),
  featureEnabled: v.boolean(),
  account: v.object({
    posthogConnected: v.boolean(),
    organizationId: v.optional(v.string()),
    organizationName: v.optional(v.string()),
    region: v.optional(posthogRegion),
    email: v.optional(v.string()),
  }),
  project: v.union(posthogAppView, v.null()),
  convexIntegrations: v.object({
    status: posthogIntegrationsStatus,
    logsActive: v.boolean(),
    errorTrackingActive: v.boolean(),
    note: v.optional(v.string()),
  }),
  error: v.optional(analyticsErrorView),
});
export type AnalyticsStatusView = Infer<typeof analyticsStatusView>;

export const posthogProjectsListView = v.object({
  organizationName: v.string(),
  region: posthogRegion,
  projects: v.array(posthogProjectChoice),
});
export type PostHogProjectsListView = Infer<typeof posthogProjectsListView>;

type AnalyticsError = Infer<typeof analyticsErrorView>;
type PostHogConnRef = { current: PostHogConn };

type AnalyticsBundle = {
  app: Doc<"apps">;
  account: Doc<"connections"> | null;
  appConn: Doc<"appConnections"> | null;
  secrets: Doc<"appSecrets">[];
  appUrls: string[];
};

function stripEphemeralErrorFields(err: AnalyticsError): AnalyticsError {
  const { connectUrl: _u, connectUrlError: _ue, ...rest } = err;
  return rest;
}

function buildAnalyticsStatus(
  bundle: Pick<AnalyticsBundle, "app" | "account" | "appConn">,
  explicitError?: AnalyticsError,
): AnalyticsStatusView {
  const { app, account, appConn } = bundle;
  const featureEnabled = app.features.includes("analytics");
  const phConn = account?.posthog ?? null;
  const phApp = appConn?.posthog ?? null;
  const active = Boolean(phApp?.active);
  const enabled = featureEnabled && active;

  const status: AnalyticsStatusView["status"] = enabled
    ? "enabled"
    : featureEnabled
      ? phConn
        ? "needs_attention"
        : "pending_connection"
      : "disabled";

  const hasStrandedStreams = Boolean(
    phApp?.convexLogsIntegrationId ||
      phApp?.convexErrorsIntegrationId ||
      appConn?.posthogUncertainStreams?.logs ||
      appConn?.posthogUncertainStreams?.errors,
  );
  const integStatus = enabled
    ? (phApp?.convexIntegrationsStatus ?? "skipped")
    : hasStrandedStreams
      ? "failed"
      : "skipped";

  const storedError =
    appConn?.posthogError &&
    !(appConn.posthogError.code === "posthog_not_connected" && phConn)
      ? appConn.posthogError
      : undefined;
  const error = explicitError ?? storedError;

  return {
    appId: app._id,
    status,
    enabled,
    featureEnabled,
    account: {
      posthogConnected: Boolean(phConn),
      ...(phConn
        ? {
            organizationId: phConn.organizationId,
            organizationName: phConn.organizationName,
            region: phConn.region,
            ...(phConn.email ? { email: phConn.email } : {}),
          }
        : {}),
    },
    project: presentPostHogApp(phApp ?? undefined),
    convexIntegrations: {
      status: integStatus,
      logsActive: enabled && integStatus === "active" && Boolean(phApp?.convexLogsIntegrationId),
      errorTrackingActive:
        enabled && integStatus === "active" && Boolean(phApp?.convexErrorsIntegrationId),
      ...(phApp?.convexIntegrationsNote ? { note: phApp.convexIntegrationsNote } : {}),
    },
    ...(error ? { error } : {}),
  };
}

type AnalyticsDbCtx = Pick<JobCtx<DataModel> & InternalCtx, "db">;

export async function bumpAnalyticsConfigSeq(
  ctx: AnalyticsDbCtx,
  appId: Id<"apps">,
): Promise<number> {
  const app = await ctx.db.get("apps", appId);
  const next = (app?.analyticsConfigSeq ?? 0) + 1;
  if (app) await ctx.db.patch("apps", appId, { analyticsConfigSeq: next });
  return next;
}

export async function markAnalyticsInactive(
  ctx: AnalyticsDbCtx,
  appId: Id<"apps">,
  opts?: { keepError?: boolean },
): Promise<void> {
  const existing = await readAppConn(ctx, appId);
  if (!existing) return;
  const patch: Partial<Doc<"appConnections">> = {
    posthogPending: undefined,
    ...(opts?.keepError ? {} : { posthogError: undefined }),
    posthogProvisioning: undefined,
  };
  if (existing.posthog?.active) {
    patch.posthog = { ...existing.posthog, active: false };
  }
  await ctx.db.patch("appConnections", existing._id, patch);
}

async function readAnalyticsBundle(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
): Promise<AnalyticsBundle | null> {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  const [{ account, appConn, secrets }, domains] = await Promise.all([
    loadAppBundle(ctx, app),
    ctx.db
      .query("domains")
      .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId))
      .collect(),
  ]);
  const verified = primaryVerifiedDomain(domains);
  const cxSite = convexSiteOrigin(appConvex(app)?.siteUrl);
  const appUrls = [
    appOrigin(app.state.slug),
    ...(cxSite ? [cxSite] : []),
    ...(verified ? [`https://${verified.hostname}`] : []),
  ];
  return { app, account, appConn, secrets, appUrls: [...new Set(appUrls)] };
}

export const getBundle = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      appConn: v.union(schema.doc("appConnections"), v.null()),
      secrets: v.array(schema.doc("appSecrets")),
      appUrls: v.array(v.string()),
    }),
    v.null(),
  ),
  handler: (ctx, { userId, appId }) => readAnalyticsBundle(ctx, userId, appId),
});

export const prepareEnable = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    ensureFeature: v.boolean(),
    pending: v.optional(posthogPendingConfig),
    clearPending: v.optional(v.boolean()),
  },
  returns: v.object({ configSeq: v.number() }),
  handler: async (ctx, { userId, appId, ensureFeature, pending, clearPending }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app && app.state.kind !== "deleting", "App not found.", 404);
    if (!ensureFeature) {
      ensure(
        app.features.includes("analytics"),
        "Enable analytics on this app before syncing integrations.",
        400,
      );
    }
    const nextSeq = (app.analyticsConfigSeq ?? 0) + 1;
    const features =
      ensureFeature && !app.features.includes("analytics")
        ? [...app.features, "analytics" as const]
        : app.features;
    await ctx.db.patch("apps", appId, {
      analyticsConfigSeq: nextSeq,
      ...(features !== app.features ? { features } : {}),
    });

    const existing = await readAppConn(ctx, appId);
    const provisioningMarker =
      app.state.kind === "ready"
        ? { configSeq: nextSeq, expiresAt: Date.now() + 120_000 }
        : undefined;
    const connPatch: Partial<Doc<"appConnections">> = {
      posthogError: undefined,
      ...(provisioningMarker ? { posthogProvisioning: provisioningMarker } : {}),
      ...(pending !== undefined
        ? { posthogPending: pending }
        : clearPending
          ? { posthogPending: undefined }
          : {}),
    };
    if (existing) {
      await ctx.db.patch("appConnections", existing._id, connPatch);
    } else if (pending !== undefined || provisioningMarker) {
      await upsertAppConn(
        ctx,
        appId,
        {
          ...(pending !== undefined ? { posthogPending: pending } : {}),
          ...(provisioningMarker ? { posthogProvisioning: provisioningMarker } : {}),
        },
        existing,
      );
    }
    return { configSeq: nextSeq };
  },
});

export const markProvisioningStart = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, expectedConfigSeq }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (
      !app ||
      app.state.kind !== "ready" ||
      !app.features.includes("analytics") ||
      (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq
    ) {
      return false;
    }
    await upsertAppConn(ctx, appId, {
      posthogProvisioning: { configSeq: expectedConfigSeq, expiresAt: Date.now() + 120_000 },
    });
    return true;
  },
});

export const clearProvisioningMarker = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, expectedConfigSeq }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const existing = await readAppConn(ctx, appId);
    if (existing?.posthogProvisioning?.configSeq === expectedConfigSeq) {
      await ctx.db.patch("appConnections", existing._id, { posthogProvisioning: undefined });
    }
    return null;
  },
});

export const claimStaleReconcileOrDefer = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    deletedLogsId: v.optional(v.string()),
    deletedErrorsId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({ mode: v.literal("disabled") }),
    v.object({ mode: v.literal("deferred") }),
    v.object({ mode: v.literal("noop") }),
    v.object({ mode: v.literal("reconcile_active"), winningSeq: v.number() }),
  ),
  handler: async (ctx, { userId, appId, deletedLogsId, deletedErrorsId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app || app.state.kind !== "ready") return { mode: "noop" as const };
    if (!app.features.includes("analytics")) return { mode: "disabled" as const };

    const winningSeq = app.analyticsConfigSeq ?? 0;
    const existing = await readAppConn(ctx, appId);
    const account = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const now = Date.now();
    const activelyProvisioning = Boolean(
      existing?.posthogProvisioning &&
        existing.posthogProvisioning.configSeq === winningSeq &&
        existing.posthogProvisioning.expiresAt > now,
    );
    const activeMatchesAccountClean = Boolean(
      existing?.posthog?.active &&
        !existing.posthogPending &&
        (!account?.posthog ||
          (existing.posthog.organizationId === account.posthog.organizationId &&
            existing.posthog.region === account.posthog.region)),
    );
    if ((activelyProvisioning || !activeMatchesAccountClean) && existing) {
      // A newer enable is actively running, pending an org/region switch, or has pending choices:
      // do NOT issue competing remote writes against stale active rows. Increment
      // posthogRemoteDirtyCount (and strip any stream IDs we deleted) so the winning enable
      // atomically detects the stale write before committing and runs one clean serial resync.
      const ph = existing.posthog;
      let nextPh = ph;
      if (
        ph &&
        ((deletedLogsId && ph.convexLogsIntegrationId === deletedLogsId) ||
          (deletedErrorsId && ph.convexErrorsIntegrationId === deletedErrorsId))
      ) {
        nextPh = {
          active: ph.active,
          projectId: ph.projectId,
          projectName: ph.projectName,
          organizationId: ph.organizationId,
          region: ph.region,
          apiHost: ph.apiHost,
          ingestHost: ph.ingestHost,
          projectToken: ph.projectToken,
          ...(ph.personalApiKey ? { personalApiKey: ph.personalApiKey } : {}),
          ...(ph.convexLogsIntegrationId && ph.convexLogsIntegrationId !== deletedLogsId
            ? { convexLogsIntegrationId: ph.convexLogsIntegrationId }
            : {}),
          ...(ph.convexErrorsIntegrationId && ph.convexErrorsIntegrationId !== deletedErrorsId
            ? { convexErrorsIntegrationId: ph.convexErrorsIntegrationId }
            : {}),
          ...(ph.convexIntegrationsStatus
            ? { convexIntegrationsStatus: ph.convexIntegrationsStatus }
            : {}),
          ...(ph.convexIntegrationsNote
            ? { convexIntegrationsNote: ph.convexIntegrationsNote }
            : {}),
          provisionedAt: ph.provisionedAt,
        };
      }
      await ctx.db.patch("appConnections", existing._id, {
        posthogRemoteDirtyCount: (existing.posthogRemoteDirtyCount ?? 0) + 1,
        ...(nextPh !== ph ? { posthog: nextPh } : {}),
      });
      return { mode: "deferred" as const };
    }

    if (!activeMatchesAccountClean) return { mode: "noop" as const };
    return { mode: "reconcile_active" as const, winningSeq };
  },
});

type UncertainStreamsState = NonNullable<Doc<"appConnections">["posthogUncertainStreams"]>;

function mergeSealedTokens(existing?: string[], added?: string): string[] | undefined {
  const list = [...(existing ?? [])];
  if (added && !list.includes(added)) {
    list.push(added);
  }
  if (!list.length) return undefined;
  return list.slice(-8);
}

function applyUncertainStreamClears(
  prev: UncertainStreamsState | undefined,
  clearLogsRev?: string,
  clearErrorsRev?: string,
): UncertainStreamsState | undefined {
  if (!prev) return undefined;
  const keepLogs = Boolean(
    prev.logs && (clearLogsRev === undefined || (prev.logsRev ?? "") !== clearLogsRev),
  );
  const keepErrors = Boolean(
    prev.errors && (clearErrorsRev === undefined || (prev.errorsRev ?? "") !== clearErrorsRev),
  );
  if (!keepLogs && !keepErrors) return undefined;
  return {
    ...(keepLogs ? { logs: true } : {}),
    ...(keepLogs && prev.logsRev !== undefined ? { logsRev: prev.logsRev } : {}),
    ...(keepLogs && prev.logsTokens?.length ? { logsTokens: prev.logsTokens } : {}),
    ...(keepErrors ? { errors: true } : {}),
    ...(keepErrors && prev.errorsRev !== undefined ? { errorsRev: prev.errorsRev } : {}),
    ...(keepErrors && prev.errorsTokens?.length ? { errorsTokens: prev.errorsTokens } : {}),
  };
}

async function unsealTokenList(
  userId: Id<"users">,
  appId: Id<"apps">,
  sealedTokens?: string[],
): Promise<string[]> {
  if (!sealedTokens?.length) return [];
  const raw = await Promise.all(
    sealedTokens.map((t) => unsealSecret(userId, SCOPES.appPostHogToken(appId), t)),
  );
  return raw.filter((t): t is string => Boolean(t));
}

export const recordUncertainStreams = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    logs: v.optional(v.boolean()),
    errors: v.optional(v.boolean()),
    projectToken: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, expectedConfigSeq, logs, errors, projectToken }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app || app.state.kind === "deleting") {
      return null;
    }
    const existing = await readAppConn(ctx, appId);
    const prev = existing?.posthogUncertainStreams;
    const nextLogs = Boolean(logs || prev?.logs);
    const nextErrors = Boolean(errors || prev?.errors);
    const nextLogsRev = logs ? crypto.randomUUID() : prev?.logsRev;
    const nextErrorsRev = errors ? crypto.randomUUID() : prev?.errorsRev;
    const nextLogsTokens = nextLogs
      ? mergeSealedTokens(prev?.logsTokens, logs ? projectToken : undefined)
      : undefined;
    const nextErrorsTokens = nextErrors
      ? mergeSealedTokens(prev?.errorsTokens, errors ? projectToken : undefined)
      : undefined;
    const next: UncertainStreamsState | undefined =
      nextLogs || nextErrors
        ? {
            ...(nextLogs ? { logs: true } : {}),
            ...(nextLogs && nextLogsRev !== undefined ? { logsRev: nextLogsRev } : {}),
            ...(nextLogsTokens ? { logsTokens: nextLogsTokens } : {}),
            ...(nextErrors ? { errors: true } : {}),
            ...(nextErrors && nextErrorsRev !== undefined ? { errorsRev: nextErrorsRev } : {}),
            ...(nextErrorsTokens ? { errorsTokens: nextErrorsTokens } : {}),
          }
        : undefined;
    const staleWhileEnabled =
      (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq && app.features.includes("analytics");
    const dirtyBump = staleWhileEnabled
      ? { posthogRemoteDirtyCount: (existing?.posthogRemoteDirtyCount ?? 0) + 1 }
      : {};
    if (existing) {
      await ctx.db.patch("appConnections", existing._id, {
        posthogUncertainStreams: next,
        ...dirtyBump,
      });
    } else if (next) {
      await upsertAppConn(ctx, appId, { posthogUncertainStreams: next, ...dirtyBump }, existing);
    }
    return null;
  },
});

export const checkCurrentSeq = internalQuery({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    requireEnabled: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, expectedConfigSeq, requireEnabled }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app || app.state.kind === "deleting") return false;
    if ((app.analyticsConfigSeq ?? 0) !== expectedConfigSeq) return false;
    return requireEnabled ? app.features.includes("analytics") : !app.features.includes("analytics");
  },
});

export const acquireProjectCreateLease = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    organizationId: v.string(),
    region: posthogRegion,
    ttlMs: v.number(),
  },
  returns: v.union(
    v.literal("acquired"),
    v.literal("busy"),
    v.literal("stale"),
    v.literal("already_exists"),
  ),
  handler: async (ctx, { userId, appId, expectedConfigSeq, organizationId, region, ttlMs }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (
      !app ||
      app.state.kind === "deleting" ||
      !app.features.includes("analytics") ||
      (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq
    ) {
      return "stale";
    }
    const existing = await readAppConn(ctx, appId);
    if (
      existing?.posthog &&
      existing.posthog.organizationId === organizationId &&
      existing.posthog.region === region
    ) {
      return "already_exists";
    }
    const now = Date.now();
    if (
      existing?.posthogCreatingLease &&
      existing.posthogCreatingLease.expiresAt > now &&
      existing.posthogCreatingLease.configSeq !== expectedConfigSeq
    ) {
      // Record this waiting configSeq so when the lease holder checkpoints or releases, it only
      // wakes this exact pending worker (never a newer explicit enable that already committed).
      if (existing.posthogCreatingLease.waitingConfigSeq !== expectedConfigSeq) {
        await ctx.db.patch("appConnections", existing._id, {
          posthogCreatingLease: {
            ...existing.posthogCreatingLease,
            waitingConfigSeq: expectedConfigSeq,
          },
        });
      }
      return "busy";
    }
    await upsertAppConn(
      ctx,
      appId,
      { posthogCreatingLease: { configSeq: expectedConfigSeq, expiresAt: now + ttlMs } },
      existing,
    );
    return "acquired";
  },
});

export const releaseProjectCreateLease = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, expectedConfigSeq }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    const existing = await readAppConn(ctx, appId);
    if (existing?.posthogCreatingLease?.configSeq === expectedConfigSeq) {
      const waitingSeq = existing.posthogCreatingLease.waitingConfigSeq;
      await ctx.db.patch("appConnections", existing._id, { posthogCreatingLease: undefined });
      const currentSeq = app?.analyticsConfigSeq ?? 0;
      const account = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      const activeMatchesAccount = Boolean(
        existing.posthog?.active &&
          !existing.posthogPending &&
          (!account?.posthog ||
            (existing.posthog.organizationId === account.posthog.organizationId &&
              existing.posthog.region === account.posthog.region)),
      );
      if (
        app &&
        app.state.kind !== "deleting" &&
        app.features.includes("analytics") &&
        waitingSeq !== undefined &&
        waitingSeq === currentSeq &&
        waitingSeq !== expectedConfigSeq &&
        !activeMatchesAccount
      ) {
        await ctx.scheduler.runAfter(0, internal.analytics.internal.configureGeneratedApp, {
          userId,
          appId,
          configSeq: currentSeq,
        });
      }
    }
    return null;
  },
});

export const checkpointPostHogProject = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    createdNewProject: v.boolean(),
    projectId: v.number(),
    projectName: v.string(),
    organizationId: v.string(),
    region: posthogRegion,
    apiHost: v.string(),
    ingestHost: v.string(),
    projectToken: v.string(),
    provisionedAt: v.number(),
  },
  returns: v.object({ stillCurrent: v.boolean() }),
  handler: async (
    ctx,
    {
      userId,
      appId,
      expectedConfigSeq,
      createdNewProject,
      projectId,
      projectName,
      organizationId,
      region,
      apiHost,
      ingestHost,
      projectToken,
      provisionedAt,
    },
  ) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app || app.state.kind === "deleting") return { stillCurrent: false };

    const stillCurrent =
      app.features.includes("analytics") && (app.analyticsConfigSeq ?? 0) === expectedConfigSeq;
    const existing = await readAppConn(ctx, appId);
    const account = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const prevPh = existing?.posthog;
    const ownsLease = existing?.posthogCreatingLease?.configSeq === expectedConfigSeq;
    const waitingSeq = ownsLease ? existing?.posthogCreatingLease?.waitingConfigSeq : undefined;

    // Persist the checkpoint when still current, OR immediately after creating a brand-new PostHog
    // project ONLY if it belongs to the user's CURRENT connected PostHog org/region, no active
    // project is already committed for that org/region, and we never overwrite an active cross-org
    // project unless a waiting worker on the current configSeq explicitly backed off on our lease.
    const currentSeq = app.analyticsConfigSeq ?? 0;
    const hasWaitingCurrentSeq = Boolean(
      ownsLease &&
        app.features.includes("analytics") &&
        waitingSeq !== undefined &&
        waitingSeq === currentSeq,
    );
    const matchesCurrentAccount = Boolean(
      account?.posthog &&
        account.posthog.organizationId === organizationId &&
        account.posthog.region === region,
    );
    const prevAlreadyActiveInTargetOrg = Boolean(
      prevPh?.active && prevPh.organizationId === organizationId && prevPh.region === region,
    );
    const canPersistNewProject =
      createdNewProject &&
      matchesCurrentAccount &&
      !prevAlreadyActiveInTargetOrg &&
      (!prevPh?.active || hasWaitingCurrentSeq);
    let nextPh = prevPh;
    if (stillCurrent || canPersistNewProject) {
      const sameProject =
        Boolean(prevPh) &&
        prevPh!.projectId === projectId &&
        prevPh!.organizationId === organizationId &&
        prevPh!.region === region;
      const checkpoint: NonNullable<Doc<"appConnections">["posthog"]> = {
        active: stillCurrent && sameProject ? prevPh!.active : false,
        projectId,
        projectName,
        organizationId,
        region,
        apiHost,
        ingestHost,
        projectToken,
        ...(prevPh?.personalApiKey ? { personalApiKey: prevPh.personalApiKey } : {}),
        ...(prevPh?.convexLogsIntegrationId
          ? { convexLogsIntegrationId: prevPh.convexLogsIntegrationId }
          : {}),
        ...(prevPh?.convexErrorsIntegrationId
          ? { convexErrorsIntegrationId: prevPh.convexErrorsIntegrationId }
          : {}),
        ...(prevPh?.convexIntegrationsStatus
          ? { convexIntegrationsStatus: prevPh.convexIntegrationsStatus }
          : {}),
        ...(prevPh?.convexIntegrationsNote
          ? { convexIntegrationsNote: prevPh.convexIntegrationsNote }
          : {}),
        provisionedAt,
      };
      nextPh = checkpoint;
      if (existing) {
        await ctx.db.patch("appConnections", existing._id, {
          posthog: checkpoint,
          ...(ownsLease ? { posthogCreatingLease: undefined } : {}),
        });
      } else {
        await upsertAppConn(ctx, appId, { posthog: checkpoint }, existing);
      }
    } else if (ownsLease && existing) {
      await ctx.db.patch("appConnections", existing._id, { posthogCreatingLease: undefined });
    }

    // Wake a newer configSeq ONLY if it actually backed off waiting on our lease and the app is not
    // already cleanly active in the current PostHog org/region.
    const activeMatchesAccount = Boolean(
      nextPh?.active &&
        !existing?.posthogPending &&
        (!account?.posthog ||
          (nextPh.organizationId === account.posthog.organizationId &&
            nextPh.region === account.posthog.region)),
    );
    if (!stillCurrent && hasWaitingCurrentSeq && !activeMatchesAccount) {
      await ctx.scheduler.runAfter(0, internal.analytics.internal.configureGeneratedApp, {
        userId,
        appId,
        configSeq: currentSeq,
      });
    }

    return { stillCurrent };
  },
});

export const recordAnalyticsError = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    requireEnabled: v.boolean(),
    skipIfActive: v.optional(v.boolean()),
    error: analyticsErrorView,
  },
  returns: v.boolean(),
  handler: async (
    ctx,
    { userId, appId, expectedConfigSeq, requireEnabled, skipIfActive, error },
  ) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app || app.state.kind === "deleting") return false;
    if ((app.analyticsConfigSeq ?? 0) !== expectedConfigSeq) return false;
    const isEnabled = app.features.includes("analytics");
    if (requireEnabled !== isEnabled) return false;
    const existing = await readAppConn(ctx, appId);
    if (skipIfActive && existing?.posthog?.active && !existing.posthogPending) {
      const account = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      const matchesAccount =
        !account?.posthog ||
        (existing.posthog.organizationId === account.posthog.organizationId &&
          existing.posthog.region === account.posthog.region);
      if (matchesAccount) return false;
    }
    const clearProv =
      requireEnabled && existing?.posthogProvisioning?.configSeq === expectedConfigSeq;
    if (existing) {
      await ctx.db.patch("appConnections", existing._id, {
        posthogError: stripEphemeralErrorFields(error),
        ...(clearProv ? { posthogProvisioning: undefined } : {}),
      });
    } else {
      await upsertAppConn(ctx, appId, { posthogError: stripEphemeralErrorFields(error) });
    }
    return true;
  },
});

export const recordReconciledStreams = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    status: posthogIntegrationsStatus,
    logsIntegrationId: v.optional(v.string()),
    errorsIntegrationId: v.optional(v.string()),
    clearUncertainLogsRev: v.optional(v.string()),
    clearUncertainErrorsRev: v.optional(v.string()),
    note: v.optional(v.string()),
    error: v.optional(analyticsErrorView),
  },
  returns: v.boolean(),
  handler: async (
    ctx,
    {
      userId,
      appId,
      expectedConfigSeq,
      status,
      logsIntegrationId,
      errorsIntegrationId,
      clearUncertainLogsRev,
      clearUncertainErrorsRev,
      note,
      error,
    },
  ) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (
      !app ||
      app.state.kind === "deleting" ||
      !app.features.includes("analytics") ||
      (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq
    ) {
      return false;
    }
    const existing = await readAppConn(ctx, appId);
    const ph = existing?.posthog;
    if (!existing || !ph || !ph.active) return false;
    const nextLogsId = logsIntegrationId ?? ph.convexLogsIntegrationId;
    const nextErrorsId = errorsIntegrationId ?? ph.convexErrorsIntegrationId;
    const hasUncertainClear =
      clearUncertainLogsRev !== undefined || clearUncertainErrorsRev !== undefined;
    const nextUncertain = hasUncertainClear
      ? applyUncertainStreamClears(
          existing.posthogUncertainStreams,
          clearUncertainLogsRev,
          clearUncertainErrorsRev,
        )
      : existing.posthogUncertainStreams;
    await ctx.db.patch("appConnections", existing._id, {
      posthog: {
        active: true,
        projectId: ph.projectId,
        projectName: ph.projectName,
        organizationId: ph.organizationId,
        region: ph.region,
        apiHost: ph.apiHost,
        ingestHost: ph.ingestHost,
        projectToken: ph.projectToken,
        ...(ph.personalApiKey ? { personalApiKey: ph.personalApiKey } : {}),
        ...(nextLogsId ? { convexLogsIntegrationId: nextLogsId } : {}),
        ...(nextErrorsId ? { convexErrorsIntegrationId: nextErrorsId } : {}),
        convexIntegrationsStatus: status,
        ...(note ? { convexIntegrationsNote: note } : {}),
        provisionedAt: ph.provisionedAt,
      },
      ...(error ? { posthogError: stripEphemeralErrorFields(error) } : {}),
      ...(hasUncertainClear ? { posthogUncertainStreams: nextUncertain } : {}),
    });
    return true;
  },
});

export const commitPostHogProvision = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    expectedDirtyCount: v.optional(v.number()),
    clearUncertainLogsRev: v.optional(v.string()),
    clearUncertainErrorsRev: v.optional(v.string()),
    posthog: posthogAppConnection,
  },
  returns: v.union(v.literal("committed"), v.literal("dirty_retry"), v.literal("stale")),
  handler: async (
    ctx,
    {
      userId,
      appId,
      expectedConfigSeq,
      expectedDirtyCount,
      clearUncertainLogsRev,
      clearUncertainErrorsRev,
      posthog,
    },
  ) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (
      !app ||
      app.state.kind === "deleting" ||
      !app.features.includes("analytics") ||
      (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq
    ) {
      return "stale" as const;
    }
    const existing = await readAppConn(ctx, appId);
    const currentDirty = existing?.posthogRemoteDirtyCount ?? 0;
    if (expectedDirtyCount !== undefined && currentDirty !== expectedDirtyCount) {
      // Persist any newly created Convex Pro stream IDs before retrying so if the retry throws or
      // exhausts attempts, a later disable still knows about and deletes those live streams.
      if (
        existing?.posthog &&
        ((posthog.convexLogsIntegrationId &&
          posthog.convexLogsIntegrationId !== existing.posthog.convexLogsIntegrationId) ||
          (posthog.convexErrorsIntegrationId &&
            posthog.convexErrorsIntegrationId !== existing.posthog.convexErrorsIntegrationId))
      ) {
        await ctx.db.patch("appConnections", existing._id, {
          posthog: {
            ...existing.posthog,
            ...(posthog.convexLogsIntegrationId
              ? { convexLogsIntegrationId: posthog.convexLogsIntegrationId }
              : {}),
            ...(posthog.convexErrorsIntegrationId
              ? { convexErrorsIntegrationId: posthog.convexErrorsIntegrationId }
              : {}),
          },
        });
      }
      return "dirty_retry" as const;
    }
    const nextPostHog = { ...posthog, active: true };
    if (existing) {
      const hasUncertainClear =
        clearUncertainLogsRev !== undefined || clearUncertainErrorsRev !== undefined;
      const nextUncertain = hasUncertainClear
        ? applyUncertainStreamClears(
            existing.posthogUncertainStreams,
            clearUncertainLogsRev,
            clearUncertainErrorsRev,
          )
        : existing.posthogUncertainStreams;
      await ctx.db.patch("appConnections", existing._id, {
        posthog: nextPostHog,
        posthogPending: undefined,
        posthogError: undefined,
        posthogProvisioning: undefined,
        ...(hasUncertainClear ? { posthogUncertainStreams: nextUncertain } : {}),
      });
    } else {
      await upsertAppConn(ctx, appId, { posthog: nextPostHog }, existing);
    }
    return "committed" as const;
  },
});

export const disableOnProjectLimit = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    error: analyticsErrorView,
  },
  returns: v.object({
    applied: v.boolean(),
    needsRemoteCleanup: v.boolean(),
    cleanupConfigSeq: v.number(),
  }),
  handler: async (ctx, { userId, appId, expectedConfigSeq, error }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (
      !app ||
      app.state.kind === "deleting" ||
      !app.features.includes("analytics") ||
      (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq
    ) {
      return {
        applied: false,
        needsRemoteCleanup: false,
        cleanupConfigSeq: app?.analyticsConfigSeq ?? 0,
      };
    }
    const existing = await readAppConn(ctx, appId);
    const ph = existing?.posthog;
    // Clear remote secrets/streams whenever the app is ready and either a PostHog project was ever
    // checkpointed (even inactive, e.g. prior setup wrote Convex secrets before GitHub failed) or
    // uncertain streams exist.
    const needsRemoteCleanup = Boolean(
      app.state.kind === "ready" &&
        (ph ||
          existing?.posthogUncertainStreams?.logs ||
          existing?.posthogUncertainStreams?.errors),
    );
    const nextSeq = expectedConfigSeq + 1;
    const nextFeatures = app.features.filter((f) => f !== "analytics");
    await ctx.db.patch("apps", appId, {
      features: nextFeatures,
      analyticsConfigSeq: nextSeq,
    });
    const cleanErr = stripEphemeralErrorFields(error);
    const patch: Partial<Doc<"appConnections">> = {
      posthogPending: undefined,
      posthogError: cleanErr,
      posthogProvisioning: undefined,
      ...(existing?.posthogCreatingLease?.configSeq === expectedConfigSeq
        ? { posthogCreatingLease: undefined }
        : {}),
      ...(ph ? { posthog: { ...ph, active: false } } : {}),
    };
    if (existing) {
      await ctx.db.patch("appConnections", existing._id, patch);
    } else {
      await upsertAppConn(ctx, appId, { posthogError: cleanErr }, existing);
    }
    return {
      applied: true,
      needsRemoteCleanup,
      cleanupConfigSeq: nextSeq,
    };
  },
});

export const beginDisable = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.optional(v.number()),
    keepError: v.optional(v.boolean()),
  },
  returns: v.object({ proceed: v.boolean(), configSeq: v.number() }),
  handler: async (ctx, { userId, appId, expectedConfigSeq, keepError }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (expectedConfigSeq !== undefined) {
      if (
        !app ||
        app.state.kind === "deleting" ||
        app.features.includes("analytics") ||
        (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq
      ) {
        return { proceed: false, configSeq: app?.analyticsConfigSeq ?? 0 };
      }
      await markAnalyticsInactive(ctx, appId, { keepError });
      return { proceed: true, configSeq: expectedConfigSeq };
    }

    ensure(app && app.state.kind !== "deleting", "App not found.", 404);
    const nextSeq = (app.analyticsConfigSeq ?? 0) + 1;
    const features = app.features.filter((f) => f !== "analytics");
    await ctx.db.patch("apps", appId, {
      analyticsConfigSeq: nextSeq,
      ...(features.length !== app.features.length ? { features } : {}),
    });
    await markAnalyticsInactive(ctx, appId, { keepError });
    return { proceed: true, configSeq: nextSeq };
  },
});

export const mergeDisableCleanup = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    deletedLogsId: v.optional(v.string()),
    deletedErrorsId: v.optional(v.string()),
    failedLogsId: v.optional(v.string()),
    failedErrorsId: v.optional(v.string()),
    clearUncertainLogsRev: v.optional(v.string()),
    clearUncertainErrorsRev: v.optional(v.string()),
    cleanupNote: v.optional(v.string()),
    cleanupError: v.optional(analyticsErrorView),
  },
  returns: v.boolean(),
  handler: async (
    ctx,
    {
      userId,
      appId,
      expectedConfigSeq,
      deletedLogsId,
      deletedErrorsId,
      failedLogsId,
      failedErrorsId,
      clearUncertainLogsRev,
      clearUncertainErrorsRev,
      cleanupNote,
      cleanupError,
    },
  ) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (
      !app ||
      app.state.kind === "deleting" ||
      app.features.includes("analytics") ||
      (app.analyticsConfigSeq ?? 0) !== expectedConfigSeq
    ) {
      return false;
    }
    const existing = await readAppConn(ctx, appId);
    const ph = existing?.posthog;
    const nextLogsId =
      failedLogsId ??
      (deletedLogsId && ph?.convexLogsIntegrationId === deletedLogsId
        ? undefined
        : ph?.convexLogsIntegrationId);
    const nextErrorsId =
      failedErrorsId ??
      (deletedErrorsId && ph?.convexErrorsIntegrationId === deletedErrorsId
        ? undefined
        : ph?.convexErrorsIntegrationId);
    const nextUncertain = applyUncertainStreamClears(
      existing?.posthogUncertainStreams,
      clearUncertainLogsRev,
      clearUncertainErrorsRev,
    );
    const hasStrandedStreams = Boolean(
      nextLogsId || nextErrorsId || nextUncertain?.logs || nextUncertain?.errors,
    );

    const nextError: AnalyticsError | undefined = cleanupError
      ? stripEphemeralErrorFields(cleanupError)
      : (existing?.posthogError ??
        (hasStrandedStreams
          ? {
              code: "cleanup_failed",
              title: "Analytics disabled, but remote cleanup needs retry",
              message:
                "Some Convex Pro streams could not be removed after disable. Run Disable again to retry.",
              action: "retry_cleanup",
              cliCommand: `disposabl analytics disable --app ${app.state.slug}`,
            }
          : undefined));
    const nextNote =
      cleanupNote ?? (hasStrandedStreams || nextError ? ph?.convexIntegrationsNote : undefined);

    const patch: Partial<Doc<"appConnections">> = {
      posthogPending: undefined,
      posthogError: nextError,
      posthogUncertainStreams: nextUncertain,
    };
    if (ph) {
      patch.posthog = {
        active: false,
        projectId: ph.projectId,
        projectName: ph.projectName,
        organizationId: ph.organizationId,
        region: ph.region,
        apiHost: ph.apiHost,
        ingestHost: ph.ingestHost,
        projectToken: ph.projectToken,
        ...(ph.personalApiKey ? { personalApiKey: ph.personalApiKey } : {}),
        ...(nextLogsId ? { convexLogsIntegrationId: nextLogsId } : {}),
        ...(nextErrorsId ? { convexErrorsIntegrationId: nextErrorsId } : {}),
        convexIntegrationsStatus: hasStrandedStreams ? "failed" : "skipped",
        ...(nextNote ? { convexIntegrationsNote: nextNote } : {}),
        provisionedAt: ph.provisionedAt,
      };
    }
    if (existing) {
      await ctx.db.patch("appConnections", existing._id, patch);
    } else if (nextError) {
      await upsertAppConn(ctx, appId, { posthogError: nextError }, existing);
    }
    return true;
  },
});

export const listPendingApps = internalQuery({
  args: { userId: v.id("users") },
  returns: v.array(v.object({ appId: v.id("apps"), configSeq: v.number() })),
  handler: async (ctx, { userId }) => {
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", "ready"))
      .collect();
    const pending: Array<{ appId: Id<"apps">; configSeq: number }> = [];
    for (const app of apps) {
      if (!app.features.includes("analytics")) continue;
      const appConn = await readAppConn(ctx, app._id);
      if (appConn?.posthog?.active && !appConn.posthogPending) continue;
      pending.push({ appId: app._id, configSeq: app.analyticsConfigSeq ?? 0 });
    }
    return pending;
  },
});

export const claimPendingApps = internalMutation({
  args: { userId: v.id("users") },
  returns: v.array(v.object({ appId: v.id("apps"), configSeq: v.number() })),
  handler: async (ctx, { userId }) => {
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", "ready"))
      .collect();
    const claimed: Array<{ appId: Id<"apps">; configSeq: number }> = [];
    for (const app of apps) {
      if (!app.features.includes("analytics")) continue;
      const appConn = await readAppConn(ctx, app._id);
      if (appConn?.posthog?.active && !appConn.posthogPending) continue;
      const nextSeq = await bumpAnalyticsConfigSeq(ctx, app._id);
      await upsertAppConn(
        ctx,
        app._id,
        { posthogProvisioning: { configSeq: nextSeq, expiresAt: Date.now() + 120_000 } },
        appConn,
      );
      claimed.push({ appId: app._id, configSeq: nextSeq });
    }
    return claimed;
  },
});

async function resolvePostHogToken(
  ctx: ActionCtx,
  userId: Id<"users">,
  connRef: PostHogConnRef,
  forceRefresh = false,
): Promise<string | null> {
  const attempt = async (conn: PostHogConn, force: boolean): Promise<string | null> => {
    let casWon = true;
    const tok = await resolvePostHogAccessToken(
      userId,
      conn,
      async (update) => {
        const updated = await ctx.runMutation(internal.connections.internal.updatePostHogTokens, {
          userId,
          organizationId: conn.organizationId,
          expectedAccessToken: conn.accessToken,
          ...update,
        });
        casWon = updated;
        if (updated) {
          connRef.current = {
            ...connRef.current,
            accessToken: update.accessToken,
            ...(update.refreshToken !== undefined ? { refreshToken: update.refreshToken } : {}),
            ...(update.expiresAt !== undefined ? { expiresAt: update.expiresAt } : {}),
          };
        }
      },
      { forceRefresh: force },
    );
    return tok && casWon ? tok : null;
  };

  const first = await attempt(connRef.current, forceRefresh);
  if (first) return first;

  // Re-read once in case a concurrent worker rotated the refresh token first.
  const freshAccount = await ctx.runQuery(internal.connections.internal.getAccountRow, {
    userId,
  });
  const freshConn = freshAccount?.posthog;
  if (
    !freshConn ||
    freshConn.organizationId !== connRef.current.organizationId ||
    freshConn.accessToken === connRef.current.accessToken
  ) {
    return null;
  }
  connRef.current = freshConn;
  return attempt(connRef.current, false);
}

async function startPostHogConnectLink(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<{ connectUrl?: string; connectUrlError?: string }> {
  try {
    const flow = await ctx.runAction(internal.connections.internal.startFlow, {
      userId,
      provider: "posthog",
    });
    return { connectUrl: flow.url };
  } catch (err) {
    return { connectUrlError: errorMessage(err, "Could not start PostHog OAuth flow.") };
  }
}

async function runWithConvexDeploymentAuth<T extends { authRevoked?: boolean }>(
  userId: Id<"users">,
  bundle: AnalyticsBundle,
  fn: (token: string, deploymentName: string) => Promise<T>,
  assertAllowed?: () => Promise<boolean>,
): Promise<{ skipped: true; aborted?: boolean } | { skipped: false; result: T }> {
  const cx = appConvex(bundle.app);
  if (!cx) return { skipped: true };

  let oauthToken: string | null = null;
  if (bundle.account?.convex && bundle.account.convex.teamId === cx.teamId) {
    try {
      const verified = await verifyConvexToken(userId, bundle.account.convex);
      if (verified.ok) oauthToken = verified.data;
    } catch {
      // Transient /v1/token_details error (e.g. 503): fall back to deployment deploy key.
    }
  }

  let oauthResult: T | null = null;
  if (oauthToken) {
    if (assertAllowed && !(await assertAllowed())) return { skipped: true, aborted: true };
    oauthResult = await fn(oauthToken, cx.deploymentName);
    if (!oauthResult.authRevoked) {
      return { skipped: false, result: oauthResult };
    }
  }

  try {
    const deployKey = await resolveDeployKey(userId, bundle.app, bundle.account, bundle.secrets);
    if (assertAllowed && !(await assertAllowed())) return { skipped: true, aborted: true };
    const keyResult = await fn(deployKey, cx.deploymentName);
    return { skipped: false, result: keyResult };
  } catch {
    return oauthResult ? { skipped: false, result: oauthResult } : { skipped: true };
  }
}

async function pushPostHogSecretsToApp(
  ctx: ActionCtx,
  userId: Id<"users">,
  bundle: AnalyticsBundle,
  values: {
    projectToken: string | null;
    ingestHost: string | null;
    personalApiKey?: string | null;
  },
): Promise<void> {
  const customConvexNames = new Set(
    bundle.secrets.filter((s) => s.target !== "github").map((s) => s.name),
  );
  const customGithubNames = new Set(
    bundle.secrets.filter((s) => s.target !== "convex").map((s) => s.name),
  );

  const cxChanges: Array<{ name: string; value: string | null }> = [];
  if (!customConvexNames.has("POSTHOG_PROJECT_TOKEN")) {
    cxChanges.push({ name: "POSTHOG_PROJECT_TOKEN", value: values.projectToken });
  }
  if (!customConvexNames.has("POSTHOG_HOST")) {
    cxChanges.push({ name: "POSTHOG_HOST", value: values.ingestHost });
  }
  if (values.personalApiKey !== undefined && !customConvexNames.has("POSTHOG_PERSONAL_API_KEY")) {
    cxChanges.push({ name: "POSTHOG_PERSONAL_API_KEY", value: values.personalApiKey });
  }

  const ghChanges: Array<{ name: string; value: string | null }> = [];
  if (!customGithubNames.has("ONE_PUBLIC_POSTHOG_KEY")) {
    ghChanges.push({ name: "ONE_PUBLIC_POSTHOG_KEY", value: values.projectToken });
  }
  if (!customGithubNames.has("ONE_PUBLIC_POSTHOG_HOST")) {
    ghChanges.push({ name: "ONE_PUBLIC_POSTHOG_HOST", value: values.ingestHost });
  }

  const ghInfo = appGithub(bundle.app);
  const canSyncGithub = Boolean(
    ghChanges.length && ghInfo && resolveGithubInstallationId(ghInfo, bundle.account),
  );

  const tasks: Promise<unknown>[] = [];
  if (cxChanges.length && appConvex(bundle.app)) {
    tasks.push(syncConvexEnvVars(userId, bundle.app, bundle.account, bundle.secrets, cxChanges));
  }
  if (canSyncGithub) {
    tasks.push(syncGithubSecrets(ctx, bundle.app, bundle.account, ghChanges));
  }
  // Wait for every destination to settle before throwing so rollback/reconcile never runs while
  // an in-flight write to the slower destination can still land afterward.
  const settled = await Promise.allSettled(tasks);
  const rejected = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (rejected) throw rejected.reason;
}

async function reconcileRemoteAfterStaleWrite(
  ctx: ActionCtx,
  opts: {
    userId: Id<"users">;
    appId: Id<"apps">;
    pushedRemoteSecrets: boolean;
    pushedProjectId?: number;
    wroteClear?: boolean;
    deletedStreams?: { logsIntegrationId?: string; errorsIntegrationId?: string };
    touchedStreams?: { logsIntegrationId?: string; errorsIntegrationId?: string };
    touchedUncertainStreams?: boolean;
  },
): Promise<AnalyticsBundle | null> {
  const { userId, appId, pushedRemoteSecrets } = opts;
  let extraLogsId = opts.touchedStreams?.logsIntegrationId;
  let extraErrorsId = opts.touchedStreams?.errorsIntegrationId;
  let deletedLogsRecord = opts.deletedStreams?.logsIntegrationId;
  let deletedErrorsRecord = opts.deletedStreams?.errorsIntegrationId;
  // Never clear touchedAnyStream once a stream mutation/deletion ran in this reconciliation, so if
  // re-enable wins during an in-flight rollback DELETE, the next pass always re-syncs Pro streams.
  let touchedAnyStream = Boolean(
    extraLogsId ||
      extraErrorsId ||
      deletedLogsRecord ||
      deletedErrorsRecord ||
      opts.touchedUncertainStreams,
  );

  // Bounded convergence loop so if desired state flips again while reconciling (e.g. enable ->
  // disable -> re-enable), we converge cleanly without infinite loops.
  for (let pass = 0; pass < 4; pass++) {
    const fresh: AnalyticsBundle | null = await ctx.runQuery(
      internal.analytics.internal.getBundle,
      { userId, appId },
    );
    if (!fresh || fresh.app.state.kind !== "ready") return fresh;

    if (!fresh.app.features.includes("analytics")) {
      const disabledSeq = fresh.app.analyticsConfigSeq ?? 0;
      const stillDisabled = () =>
        ctx.runQuery(internal.analytics.internal.checkCurrentSeq, {
          userId,
          appId,
          expectedConfigSeq: disabledSeq,
          requireEnabled: false,
        });

      const problems: string[] = [];
      if (pushedRemoteSecrets && (await stillDisabled())) {
        try {
          await pushPostHogSecretsToApp(ctx, userId, fresh, {
            projectToken: null,
            ingestHost: null,
            personalApiKey: null,
          });
        } catch (err) {
          problems.push(
            `Secrets cleanup failed: ${errorMessage(err, "could not clear remote PostHog variables")}`,
          );
        }
      }

      const targetLogsId = extraLogsId ?? fresh.appConn?.posthog?.convexLogsIntegrationId;
      const targetErrorsId = extraErrorsId ?? fresh.appConn?.posthog?.convexErrorsIntegrationId;
      const uncertain = fresh.appConn?.posthogUncertainStreams;
      const inspectedLogsRev = uncertain?.logs ? (uncertain.logsRev ?? "") : undefined;
      const inspectedErrorsRev = uncertain?.errors ? (uncertain.errorsRev ?? "") : undefined;
      const needStreamCleanup = Boolean(
        targetLogsId || targetErrorsId || uncertain?.logs || uncertain?.errors,
      );
      let clearedLogsId: string | undefined;
      let clearedErrorsId: string | undefined;
      let failedLogsId: string | undefined;
      let failedErrorsId: string | undefined;
      let clearUncertainLogsRev: string | undefined;
      let clearUncertainErrorsRev: string | undefined;

      if (needStreamCleanup && (await stillDisabled())) {
        touchedAnyStream = true;
        const [uncertainLogsTokens, uncertainErrorsTokens, currentProjectToken] = await Promise.all([
          unsealTokenList(userId, appId, uncertain?.logsTokens),
          unsealTokenList(userId, appId, uncertain?.errorsTokens),
          fresh.appConn?.posthog?.projectToken
            ? unsealSecret(userId, SCOPES.appPostHogToken(appId), fresh.appConn.posthog.projectToken)
            : Promise.resolve(null),
        ]);
        const cleaned = await runWithConvexDeploymentAuth(
          userId,
          fresh,
          (tok, depName) =>
            removeConvexPostHogIntegrations(tok, depName, {
              logsIntegrationId: targetLogsId,
              errorsIntegrationId: targetErrorsId,
              uncertainLogs: Boolean(uncertain?.logs),
              uncertainErrors: Boolean(uncertain?.errors),
              uncertainLogsTokens,
              uncertainErrorsTokens,
              ...(currentProjectToken ? { projectToken: currentProjectToken } : {}),
            }),
          stillDisabled,
        ).catch(() => ({ skipped: true as const, aborted: false }));

        if (cleaned.skipped) {
          if (cleaned.aborted) {
            continue;
          }
          failedLogsId = targetLogsId;
          failedErrorsId = targetErrorsId;
          problems.push(
            "Convex Pro stream cleanup skipped because no valid Convex token or deploy key was available.",
          );
        } else if (cleaned.result.ok) {
          clearedLogsId = targetLogsId;
          clearedErrorsId = targetErrorsId;
          clearUncertainLogsRev = inspectedLogsRev;
          clearUncertainErrorsRev = inspectedErrorsRev;
          const actualDeletedLogs = cleaned.result.deletedLogsId ?? targetLogsId;
          const actualDeletedErrors = cleaned.result.deletedErrorsId ?? targetErrorsId;
          if (actualDeletedLogs) deletedLogsRecord = actualDeletedLogs;
          if (actualDeletedErrors) deletedErrorsRecord = actualDeletedErrors;
          extraLogsId = undefined;
          extraErrorsId = undefined;
        } else {
          if (!cleaned.result.remainingLogsId) {
            clearedLogsId = targetLogsId;
            const actualDeletedLogs = cleaned.result.deletedLogsId ?? targetLogsId;
            if (actualDeletedLogs) deletedLogsRecord = actualDeletedLogs;
          }
          if (!cleaned.result.remainingErrorsId) {
            clearedErrorsId = targetErrorsId;
            const actualDeletedErrors = cleaned.result.deletedErrorsId ?? targetErrorsId;
            if (actualDeletedErrors) deletedErrorsRecord = actualDeletedErrors;
          }
          failedLogsId = cleaned.result.remainingLogsId;
          failedErrorsId = cleaned.result.remainingErrorsId;
          if (cleaned.result.resolvedUncertainLogs) {
            clearUncertainLogsRev = inspectedLogsRev;
          }
          if (cleaned.result.resolvedUncertainErrors) {
            clearUncertainErrorsRev = inspectedErrorsRev;
          }
          extraLogsId = failedLogsId;
          extraErrorsId = failedErrorsId;
          problems.push(
            `Convex Pro stream removal failed: ${cleaned.result.error ?? "unknown error"}`,
          );
        }
      }

      const cleanupNote = problems.length ? problems.join(" ") : undefined;
      const cleanupError: AnalyticsError | undefined = cleanupNote
        ? {
            code: "cleanup_failed",
            title: "Analytics disabled, but remote cleanup needs retry",
            message: `${cleanupNote} Run Disable again to retry removing the remaining remote secrets or Convex Pro streams.`,
            action: "retry_cleanup",
            cliCommand: `disposabl analytics disable --app ${fresh.app.state.slug}`,
          }
        : undefined;

      const merged = await ctx.runMutation(internal.analytics.internal.mergeDisableCleanup, {
        userId,
        appId,
        expectedConfigSeq: disabledSeq,
        ...(clearedLogsId ? { deletedLogsId: clearedLogsId } : {}),
        ...(clearedErrorsId ? { deletedErrorsId: clearedErrorsId } : {}),
        ...(failedLogsId ? { failedLogsId } : {}),
        ...(failedErrorsId ? { failedErrorsId } : {}),
        ...(clearUncertainLogsRev !== undefined ? { clearUncertainLogsRev } : {}),
        ...(clearUncertainErrorsRev !== undefined ? { clearUncertainErrorsRev } : {}),
        ...(cleanupNote ? { cleanupNote } : {}),
        ...(cleanupError ? { cleanupError } : {}),
      });
      if (!merged) continue;
      return ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
    }

    if (!pushedRemoteSecrets && !touchedAnyStream) {
      return fresh;
    }

    // Atomically decide whether a winning enable is currently in flight (defer to it via
    // posthogRemoteDirtyCount so we never issue competing remote writes!) or already committed
    // active: true (reconcile its final committed credentials & Pro streams directly).
    const decision = await ctx.runMutation(
      internal.analytics.internal.claimStaleReconcileOrDefer,
      {
        userId,
        appId,
        ...(deletedLogsRecord ? { deletedLogsId: deletedLogsRecord } : {}),
        ...(deletedErrorsRecord ? { deletedErrorsId: deletedErrorsRecord } : {}),
      },
    );
    if (decision.mode === "disabled") continue;
    if (decision.mode === "deferred" || decision.mode === "noop") {
      return ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
    }

    const latestFresh: AnalyticsBundle | null = await ctx.runQuery(
      internal.analytics.internal.getBundle,
      { userId, appId },
    );
    const winPh = latestFresh?.appConn?.posthog;
    if (!latestFresh || !winPh?.active) return latestFresh ?? fresh;

    const winningSeq = decision.winningSeq;
    const stillWinning = () =>
      ctx.runQuery(internal.analytics.internal.checkCurrentSeq, {
        userId,
        appId,
        expectedConfigSeq: winningSeq,
        requireEnabled: true,
      });

    const winToken = await unsealSecret(userId, SCOPES.appPostHogToken(appId), winPh.projectToken);
    if (!winToken) return latestFresh;
    const winPersonal = winPh.personalApiKey
      ? ((await unsealSecret(userId, SCOPES.appPostHogPersonalKey(appId), winPh.personalApiKey)) ??
        undefined)
      : null;

    if (!(await stillWinning())) continue;
    try {
      await pushPostHogSecretsToApp(ctx, userId, latestFresh, {
        projectToken: winToken,
        ingestHost: winPh.ingestHost,
        personalApiKey: winPersonal,
      });
      if (touchedAnyStream && (await stillWinning())) {
        const uncertain = latestFresh.appConn?.posthogUncertainStreams;
        const hadUncertainLogs = Boolean(uncertain?.logs);
        const hadUncertainErrors = Boolean(uncertain?.errors);
        const inspectedLogsRev = hadUncertainLogs ? (uncertain?.logsRev ?? "") : undefined;
        const inspectedErrorsRev = hadUncertainErrors ? (uncertain?.errorsRev ?? "") : undefined;
        const [adoptUncertainLogsTokens, adoptUncertainErrorsTokens] = await Promise.all([
          unsealTokenList(userId, appId, uncertain?.logsTokens),
          unsealTokenList(userId, appId, uncertain?.errorsTokens),
        ]);
        const streamRes = await runWithConvexDeploymentAuth(
          userId,
          latestFresh,
          (tok, depName) =>
            syncConvexPostHogIntegrations(tok, depName, {
              projectToken: winToken,
              host: winPh.ingestHost,
              serviceName: latestFresh.app.state.slug,
              existingLogsId: winPh.convexLogsIntegrationId ?? extraLogsId,
              existingErrorsId: winPh.convexErrorsIntegrationId ?? extraErrorsId,
              adoptUncertainLogs: hadUncertainLogs,
              adoptUncertainErrors: hadUncertainErrors,
              adoptUncertainLogsTokens,
              adoptUncertainErrorsTokens,
            }),
          stillWinning,
        );
        if (streamRes.skipped && streamRes.aborted) {
          continue;
        }
        // Track any newly created stream IDs immediately so if a superseding disable wins before
        // recordReconciledStreams commits, the next disabled-cleanup pass deletes them too.
        if (!streamRes.skipped) {
          if (streamRes.result.logsIntegrationId) {
            extraLogsId = streamRes.result.logsIntegrationId;
          }
          if (streamRes.result.errorsIntegrationId) {
            extraErrorsId = streamRes.result.errorsIntegrationId;
          }
          if (streamRes.result.uncertainLogsCreate || streamRes.result.uncertainErrorsCreate) {
            await ctx.runMutation(internal.analytics.internal.recordUncertainStreams, {
              userId,
              appId,
              expectedConfigSeq: winningSeq,
              ...(streamRes.result.uncertainLogsCreate ? { logs: true } : {}),
              ...(streamRes.result.uncertainErrorsCreate ? { errors: true } : {}),
              projectToken: winPh.projectToken,
            });
          }
        }
        const clearUncertainLogsRev =
          !streamRes.skipped && streamRes.result.resolvedUncertainLogs
            ? inspectedLogsRev
            : undefined;
        const clearUncertainErrorsRev =
          !streamRes.skipped && streamRes.result.resolvedUncertainErrors
            ? inspectedErrorsRev
            : undefined;
        if (streamRes.skipped || streamRes.result.status === "failed") {
          const reason = streamRes.skipped
            ? "No valid Convex token or deploy key was available to reconcile Pro streams."
            : (streamRes.result.note ?? "Convex Pro stream reconciliation failed.");
          const recorded = await ctx.runMutation(
            internal.analytics.internal.recordReconciledStreams,
            {
              userId,
              appId,
              expectedConfigSeq: winningSeq,
              status: "failed",
              ...(!streamRes.skipped && streamRes.result.logsIntegrationId
                ? { logsIntegrationId: streamRes.result.logsIntegrationId }
                : {}),
              ...(!streamRes.skipped && streamRes.result.errorsIntegrationId
                ? { errorsIntegrationId: streamRes.result.errorsIntegrationId }
                : {}),
              ...(clearUncertainLogsRev !== undefined ? { clearUncertainLogsRev } : {}),
              ...(clearUncertainErrorsRev !== undefined ? { clearUncertainErrorsRev } : {}),
              note: reason,
              error: {
                code: "posthog_error",
                title: "Analytics streams need resync",
                message: `Could not reconcile Convex Pro PostHog streams after a concurrent update (${reason}). Run Sync to ensure streams point to the active project.`,
                action: "retry",
              },
            },
          );
          if (!recorded) continue;
          return ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
        }
        const saved = await ctx.runMutation(internal.analytics.internal.recordReconciledStreams, {
          userId,
          appId,
          expectedConfigSeq: winningSeq,
          status: streamRes.result.status,
          ...(streamRes.result.logsIntegrationId
            ? { logsIntegrationId: streamRes.result.logsIntegrationId }
            : {}),
          ...(streamRes.result.errorsIntegrationId
            ? { errorsIntegrationId: streamRes.result.errorsIntegrationId }
            : {}),
          ...(clearUncertainLogsRev !== undefined ? { clearUncertainLogsRev } : {}),
          ...(clearUncertainErrorsRev !== undefined ? { clearUncertainErrorsRev } : {}),
          ...(streamRes.result.note !== undefined ? { note: streamRes.result.note } : {}),
        });
        if (!saved) continue;
      }
    } catch (err) {
      await ctx.runMutation(internal.analytics.internal.recordAnalyticsError, {
        userId,
        appId,
        expectedConfigSeq: winningSeq,
        requireEnabled: true,
        error: {
          code: "posthog_error",
          title: "Analytics credentials need resync",
          message: `Could not reconcile PostHog credentials after a concurrent update (${errorMessage(err, "sync failed")}). Run Sync to ensure the active project is configured.`,
          action: "retry",
        },
      });
      return ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
    }

    if (await stillWinning()) {
      return ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
    }
  }

  return ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
}

async function provisionAnalyticsForApp(
  ctx: ActionCtx,
  opts: {
    userId: Id<"users">;
    appId: Id<"apps">;
    projectId?: number;
    personalApiKey?: string | null;
    ensureFeature?: boolean;
    automatic?: boolean;
    expectedConfigSeq?: number;
  },
): Promise<AnalyticsStatusView> {
  const {
    userId,
    appId,
    projectId: explicitProjectId,
    personalApiKey: explicitPersonalApiKey,
    ensureFeature = true,
    automatic = false,
    expectedConfigSeq,
  } = opts;

  if (explicitProjectId !== undefined) {
    ensure(isValidPostHogProjectId(explicitProjectId), "Invalid PostHog project ID.", 400);
  }

  let bundle: AnalyticsBundle | null = await ctx.runQuery(internal.analytics.internal.getBundle, {
    userId,
    appId,
  });
  ensure(bundle, "App not found.", 404);

  let configSeq: number;
  let effectiveProjectId = explicitProjectId;
  let effectivePersonalApiKey = explicitPersonalApiKey;

  const queued = bundle.appConn?.posthogPending;
  const applyQueuedChoices = async () => {
    if (!queued) return;
    if (effectiveProjectId === undefined && queued.projectId !== undefined) {
      effectiveProjectId = queued.projectId;
    }
    if (effectivePersonalApiKey === undefined && queued.personalApiKey !== undefined) {
      if (queued.personalApiKey === null) {
        effectivePersonalApiKey = null;
      } else {
        effectivePersonalApiKey =
          (await unsealSecret(
            userId,
            SCOPES.appPostHogPersonalKey(appId),
            queued.personalApiKey,
          )) ?? undefined;
      }
    }
  };

  if (automatic) {
    configSeq = expectedConfigSeq ?? bundle.app.analyticsConfigSeq ?? 0;
    if (
      bundle.app.state.kind === "deleting" ||
      !bundle.app.features.includes("analytics") ||
      (bundle.app.analyticsConfigSeq ?? 0) !== configSeq
    ) {
      return buildAnalyticsStatus(bundle);
    }
    if (bundle.app.state.kind === "ready") {
      const marked = await ctx.runMutation(internal.analytics.internal.markProvisioningStart, {
        userId,
        appId,
        expectedConfigSeq: configSeq,
      });
      if (!marked) return buildAnalyticsStatus(bundle);
    }
    await applyQueuedChoices();
  } else {
    await applyQueuedChoices();
    const cleanEffectiveKey =
      effectivePersonalApiKey === undefined ? undefined : effectivePersonalApiKey?.trim() || null;
    const hasPendingChoices = effectiveProjectId !== undefined || cleanEffectiveKey !== undefined;
    // Always persist requested projectId/personalApiKey until commit or disable so retries and
    // OAuth reconnects never drop the user's chosen project or key after a transient/auth failure.
    const sealedQueuedKey =
      cleanEffectiveKey !== undefined
        ? cleanEffectiveKey
          ? await sealSecret(userId, SCOPES.appPostHogPersonalKey(appId), cleanEffectiveKey)
          : null
        : undefined;
    const pendingPayload = hasPendingChoices
      ? {
          ...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {}),
          ...(sealedQueuedKey !== undefined ? { personalApiKey: sealedQueuedKey } : {}),
          requestedAt: Date.now(),
        }
      : undefined;

    const prepared = await ctx.runMutation(internal.analytics.internal.prepareEnable, {
      userId,
      appId,
      ensureFeature,
      ...(pendingPayload ? { pending: pendingPayload } : {}),
    });
    configSeq = prepared.configSeq;

    bundle = await ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
    ensure(bundle, "App not found.", 404);
  }

  const isStillCurrent = () =>
    ctx.runQuery(internal.analytics.internal.checkCurrentSeq, {
      userId,
      appId,
      expectedConfigSeq: configSeq,
      requireEnabled: true,
    });

  const failWith = async (err: AnalyticsError): Promise<AnalyticsStatusView> => {
    const recorded = await ctx.runMutation(internal.analytics.internal.recordAnalyticsError, {
      userId,
      appId,
      expectedConfigSeq: configSeq,
      requireEnabled: true,
      ...(automatic ? { skipIfActive: true } : {}),
      error: err,
    });
    const fresh: AnalyticsBundle | null = await ctx.runQuery(
      internal.analytics.internal.getBundle,
      { userId, appId },
    );
    return buildAnalyticsStatus(fresh ?? bundle, recorded ? err : undefined);
  };

  if (bundle.app.state.kind !== "ready") {
    return buildAnalyticsStatus(bundle, {
      code: "app_not_ready",
      title: "App provisioning in progress",
      message:
        "Analytics is queued and will automatically finish provisioning once your app finishes creating its Convex deployment.",
      action: "retry",
    });
  }

  const initialPhConn = bundle.account?.posthog ?? null;
  if (!initialPhConn) {
    const link = automatic ? {} : await startPostHogConnectLink(ctx, userId);
    return failWith({
      code: "posthog_not_connected",
      title: "Connect PostHog",
      message:
        "Connect your PostHog account via OAuth so Disposabl can create or link a project and configure analytics automatically.",
      action: "connect_posthog",
      ...link,
      cliCommand: "disposabl analytics connect-posthog",
    });
  }

  const phConnRef: PostHogConnRef = { current: initialPhConn };
  let accessToken = await resolvePostHogToken(ctx, userId, phConnRef);
  if (!accessToken) {
    const link = automatic ? {} : await startPostHogConnectLink(ctx, userId);
    return failWith({
      code: "posthog_auth_revoked",
      title: "PostHog connection expired",
      message: "Your PostHog OAuth session expired. Reconnect PostHog and retry.",
      action: "connect_posthog",
      ...link,
      cliCommand: "disposabl analytics connect-posthog",
    });
  }

  const existingAppPh = bundle.appConn?.posthog ?? null;
  let targetProject: PostHogProjectSummary | null = null;
  let createdNewProject = false;
  let existingAppUrls: string[] | undefined;
  let pushedRemoteSecrets = false;
  let keepProvisioningMarker = false;
  let touchedUncertainStreams = false;
  let touchedStreams: { logsIntegrationId?: string; errorsIntegrationId?: string } = {};

  const rollbackSupersededSetup = () =>
    reconcileRemoteAfterStaleWrite(ctx, {
      userId,
      appId,
      pushedRemoteSecrets,
      ...(targetProject ? { pushedProjectId: targetProject.id } : {}),
      touchedStreams,
      ...(touchedUncertainStreams ? { touchedUncertainStreams: true } : {}),
    });

  const runWithRefresh = async <T extends { ok: boolean; status?: number; errorCode?: string }>(
    fn: (tok: string) => Promise<T>,
  ): Promise<T> => {
    const first = await fn(accessToken!);
    if (!first.ok && (first.status === 401 || first.errorCode === "posthog_auth_revoked")) {
      const refreshed = await resolvePostHogToken(ctx, userId, phConnRef, true);
      if (refreshed) {
        accessToken = refreshed;
        return fn(refreshed);
      }
    }
    return first;
  };

  try {
    if (effectiveProjectId !== undefined) {
      const fetched = await runWithRefresh((tok) =>
        getPostHogProject(
          phConnRef.current.apiHost,
          tok,
          phConnRef.current.organizationId,
          effectiveProjectId!,
        ),
      );
      if (!fetched.ok) {
        if (fetched.status === 401) {
          const link = automatic ? {} : await startPostHogConnectLink(ctx, userId);
          return failWith({
            code: "posthog_auth_revoked",
            title: "PostHog connection expired",
            message: "Your PostHog OAuth session expired. Reconnect PostHog and retry.",
            action: "connect_posthog",
            ...link,
            cliCommand: "disposabl analytics connect-posthog",
          });
        }
        return failWith({
          code: fetched.status === 403 ? "posthog_permission_denied" : "posthog_error",
          title: "Could not access PostHog project",
          message: fetched.message,
          action: "retry",
        });
      }
      targetProject = fetched.project;
      existingAppUrls = fetched.appUrls;
    } else if (
      existingAppPh &&
      existingAppPh.organizationId === phConnRef.current.organizationId &&
      existingAppPh.region === phConnRef.current.region
    ) {
      const existingToken = await unsealSecret(
        userId,
        SCOPES.appPostHogToken(appId),
        existingAppPh.projectToken,
      );
      if (existingToken) {
        targetProject = {
          id: existingAppPh.projectId,
          name: existingAppPh.projectName,
          apiToken: existingToken,
          isDemo: false,
        };
      }
    }

    if (!targetProject) {
      const lease = await ctx.runMutation(internal.analytics.internal.acquireProjectCreateLease, {
        userId,
        appId,
        expectedConfigSeq: configSeq,
        organizationId: phConnRef.current.organizationId,
        region: phConnRef.current.region,
        ttlMs: 90_000,
      });
      if (lease === "stale" || lease === "busy") {
        // Keep posthogProvisioning active when backing off on "busy" so stale reconciles still
        // defer until the lease holder wakes our waitingConfigSeq and finishes provisioning.
        if (lease === "busy") keepProvisioningMarker = true;
        const fresh = await ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
        return buildAnalyticsStatus(fresh ?? bundle);
      }
      if (lease === "already_exists") {
        const fresh = await ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
        const savedPh = fresh?.appConn?.posthog;
        if (
          savedPh &&
          savedPh.organizationId === phConnRef.current.organizationId &&
          savedPh.region === phConnRef.current.region
        ) {
          const unsealed = await unsealSecret(
            userId,
            SCOPES.appPostHogToken(appId),
            savedPh.projectToken,
          );
          if (unsealed) {
            targetProject = {
              id: savedPh.projectId,
              name: savedPh.projectName,
              apiToken: unsealed,
              isDemo: false,
            };
          }
        }
      }

      if (!targetProject) {
        let created;
        try {
          created = await runWithRefresh((tok) =>
            createPostHogProject(
              phConnRef.current.apiHost,
              tok,
              phConnRef.current.organizationId,
              bundle.app.name,
              bundle.appUrls,
            ),
          );
        } catch (err) {
          await ctx.runMutation(internal.analytics.internal.releaseProjectCreateLease, {
            userId,
            appId,
            expectedConfigSeq: configSeq,
          });
          throw err;
        }
        if (!created.ok) {
          if (created.errorCode === "posthog_project_limit") {
            const tierLabel =
              created.limitTier === "free"
                ? "Analytics disabled — PostHog Free limit (1 project)"
                : created.limitTier === "pay_as_you_go"
                  ? "Analytics disabled — PostHog Pay-as-you-go limit (6 projects)"
                  : "Analytics disabled — PostHog project limit reached";
            const limitError: AnalyticsError = {
              code: "posthog_project_limit",
              title: tierLabel,
              message: created.message,
              action: "upgrade_or_link_project",
              ...(created.billingUrl ? { billingUrl: created.billingUrl } : {}),
              ...(created.limitTier ? { limitTier: created.limitTier } : {}),
              ...(created.projectLimit !== undefined ? { projectLimit: created.projectLimit } : {}),
              ...(created.existingProjects?.length
                ? {
                    existingProjects: created.existingProjects.map((p) => ({
                      id: p.id,
                      name: p.name,
                    })),
                  }
                : {}),
              cliCommand: `disposabl analytics enable --app ${bundle.app.state.slug} --project-id <id>`,
            };
            const disabled = await ctx.runMutation(
              internal.analytics.internal.disableOnProjectLimit,
              {
                userId,
                appId,
                expectedConfigSeq: configSeq,
                error: limitError,
              },
            );
            if (!disabled.applied) {
              await ctx.runMutation(internal.analytics.internal.releaseProjectCreateLease, {
                userId,
                appId,
                expectedConfigSeq: configSeq,
              });
            } else if (disabled.needsRemoteCleanup) {
              return disableAnalyticsForApp(ctx, {
                userId,
                appId,
                expectedConfigSeq: disabled.cleanupConfigSeq,
                keepError: true,
              });
            }
            const fresh: AnalyticsBundle | null = await ctx.runQuery(
              internal.analytics.internal.getBundle,
              { userId, appId },
            );
            return buildAnalyticsStatus(fresh ?? bundle, disabled.applied ? limitError : undefined);
          }
          await ctx.runMutation(internal.analytics.internal.releaseProjectCreateLease, {
            userId,
            appId,
            expectedConfigSeq: configSeq,
          });
          if (created.errorCode === "posthog_auth_revoked") {
            const link = automatic ? {} : await startPostHogConnectLink(ctx, userId);
            return failWith({
              code: "posthog_auth_revoked",
              title: "PostHog connection expired",
              message: created.message,
              action: "connect_posthog",
              ...link,
              cliCommand: "disposabl analytics connect-posthog",
            });
          }
          return failWith({
            code: created.errorCode,
            title: "PostHog provisioning failed",
            message: created.message,
            action: "retry",
          });
        }
        targetProject = created.project;
        createdNewProject = true;
      }
    }

    const phConn = phConnRef.current;
    const sealedToken = await sealSecret(
      userId,
      SCOPES.appPostHogToken(appId),
      targetProject.apiToken,
    );

    // Checkpoint project + token BEFORE fallible settings/secrets/streams steps so retries never
    // lose a newly created project or burn another slot against PostHog's project limit.
    const cp = await ctx.runMutation(internal.analytics.internal.checkpointPostHogProject, {
      userId,
      appId,
      expectedConfigSeq: configSeq,
      createdNewProject,
      projectId: targetProject.id,
      projectName: targetProject.name,
      organizationId: phConn.organizationId,
      region: phConn.region,
      apiHost: phConn.apiHost,
      ingestHost: phConn.ingestHost,
      projectToken: sealedToken,
      provisionedAt: Date.now(),
    });
    if (!cp.stillCurrent) {
      const fresh = await ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
      return buildAnalyticsStatus(fresh ?? bundle);
    }

    if (!createdNewProject) {
      const settingsRes = await runWithRefresh((tok) =>
        configurePostHogProjectSettings(
          phConnRef.current.apiHost,
          tok,
          phConnRef.current.organizationId,
          targetProject!.id,
          bundle.appUrls,
          existingAppUrls,
        ),
      );
      if (!settingsRes.ok) {
        if (settingsRes.status === 401) {
          const link = automatic ? {} : await startPostHogConnectLink(ctx, userId);
          return failWith({
            code: "posthog_auth_revoked",
            title: "PostHog connection expired",
            message: "Your PostHog OAuth session expired. Reconnect PostHog and retry.",
            action: "connect_posthog",
            ...link,
            cliCommand: "disposabl analytics connect-posthog",
          });
        }
        return failWith({
          code: settingsRes.status === 403 ? "posthog_permission_denied" : "posthog_error",
          title: "Could not update PostHog capture settings",
          message: `PostHog project settings could not be updated (${settingsRes.message}). Retry setup so session replay, error tracking, and allowed URLs are configured.`,
          action: "retry",
        });
      }
    }

    if (!(await isStillCurrent())) {
      const fresh = await ctx.runQuery(internal.analytics.internal.getBundle, { userId, appId });
      return buildAnalyticsStatus(fresh ?? bundle);
    }

    // Resolve optional Personal API Key (used by @posthog/convex for local server-side flag evaluation).
    let resolvedPersonalKey: string | null | undefined = undefined;
    let sealedPersonalKey = existingAppPh?.personalApiKey;
    if (effectivePersonalApiKey !== undefined) {
      const cleanPersonal = effectivePersonalApiKey?.trim() || null;
      resolvedPersonalKey = cleanPersonal;
      sealedPersonalKey = cleanPersonal
        ? await sealSecret(userId, SCOPES.appPostHogPersonalKey(appId), cleanPersonal)
        : undefined;
    } else if (existingAppPh?.personalApiKey) {
      resolvedPersonalKey =
        (await unsealSecret(
          userId,
          SCOPES.appPostHogPersonalKey(appId),
          existingAppPh.personalApiKey,
        )) ?? undefined;
    }

    // Sync PostHog secrets & Convex Pro streams inside a bounded dirty-retry loop so if any older
    // disable/enable/runAppSync finishes a stale remote write while we are mid-push, we cleanly
    // re-push and re-sync ONCE after that stale writer has completely finished.
    let commitOutcome: "committed" | "dirty_retry" | "stale" = "stale";
    for (let syncAttempt = 0; syncAttempt < 3; syncAttempt++) {
      const preSyncBundle: AnalyticsBundle | null = await ctx.runQuery(
        internal.analytics.internal.getBundle,
        { userId, appId },
      );
      if (!preSyncBundle || preSyncBundle.app.state.kind !== "ready") {
        commitOutcome = "stale";
        break;
      }
      const dirtyBeforePush = preSyncBundle.appConn?.posthogRemoteDirtyCount ?? 0;
      const latestLogsId =
        touchedStreams.logsIntegrationId ??
        preSyncBundle.appConn?.posthog?.convexLogsIntegrationId;
      const latestErrorsId =
        touchedStreams.errorsIntegrationId ??
        preSyncBundle.appConn?.posthog?.convexErrorsIntegrationId;

      pushedRemoteSecrets = true;
      await pushPostHogSecretsToApp(ctx, userId, preSyncBundle, {
        projectToken: targetProject.apiToken,
        ingestHost: phConn.ingestHost,
        personalApiKey: resolvedPersonalKey,
      });

      if (!(await isStillCurrent())) {
        commitOutcome = "stale";
        break;
      }

      let convexIntegrations: {
        status: "active" | "pro_plan_required" | "skipped" | "failed";
        logsIntegrationId?: string;
        errorsIntegrationId?: string;
        note?: string;
      } = {
        status: "skipped",
        ...(latestLogsId ? { logsIntegrationId: latestLogsId } : {}),
        ...(latestErrorsId ? { errorsIntegrationId: latestErrorsId } : {}),
      };

      const uncertain = preSyncBundle.appConn?.posthogUncertainStreams;
      const hadUncertainLogs = Boolean(uncertain?.logs);
      const hadUncertainErrors = Boolean(uncertain?.errors);
      const inspectedLogsRev = hadUncertainLogs ? (uncertain?.logsRev ?? "") : undefined;
      const inspectedErrorsRev = hadUncertainErrors ? (uncertain?.errorsRev ?? "") : undefined;
      const [adoptUncertainLogsTokens, adoptUncertainErrorsTokens] = await Promise.all([
        unsealTokenList(userId, appId, uncertain?.logsTokens),
        unsealTokenList(userId, appId, uncertain?.errorsTokens),
      ]);

      const syncedStreams = await runWithConvexDeploymentAuth(
        userId,
        preSyncBundle,
        (tok, depName) =>
          syncConvexPostHogIntegrations(tok, depName, {
            projectToken: targetProject!.apiToken,
            host: phConn.ingestHost,
            serviceName: preSyncBundle.app.state.slug,
            existingLogsId: latestLogsId,
            existingErrorsId: latestErrorsId,
            adoptUncertainLogs: hadUncertainLogs,
            adoptUncertainErrors: hadUncertainErrors,
            adoptUncertainLogsTokens,
            adoptUncertainErrorsTokens,
          }),
        isStillCurrent,
      );
      if (syncedStreams.skipped && syncedStreams.aborted) {
        commitOutcome = "stale";
        break;
      }
      if (!syncedStreams.skipped) {
        if (syncedStreams.result.uncertainLogsCreate || syncedStreams.result.uncertainErrorsCreate) {
          touchedUncertainStreams = true;
          await ctx.runMutation(internal.analytics.internal.recordUncertainStreams, {
            userId,
            appId,
            expectedConfigSeq: configSeq,
            ...(syncedStreams.result.uncertainLogsCreate ? { logs: true } : {}),
            ...(syncedStreams.result.uncertainErrorsCreate ? { errors: true } : {}),
            projectToken: sealedToken,
          });
        }
        convexIntegrations = {
          status: syncedStreams.result.status,
          ...(syncedStreams.result.logsIntegrationId
            ? { logsIntegrationId: syncedStreams.result.logsIntegrationId }
            : {}),
          ...(syncedStreams.result.errorsIntegrationId
            ? { errorsIntegrationId: syncedStreams.result.errorsIntegrationId }
            : {}),
          ...(syncedStreams.result.note ? { note: syncedStreams.result.note } : {}),
        };
        touchedStreams = {
          logsIntegrationId: convexIntegrations.logsIntegrationId,
          errorsIntegrationId: convexIntegrations.errorsIntegrationId,
        };
      }

      const clearUncertainLogsRev =
        !syncedStreams.skipped && syncedStreams.result.resolvedUncertainLogs
          ? inspectedLogsRev
          : undefined;
      const clearUncertainErrorsRev =
        !syncedStreams.skipped && syncedStreams.result.resolvedUncertainErrors
          ? inspectedErrorsRev
          : undefined;

      const savedPostHog: NonNullable<Doc<"appConnections">["posthog"]> = {
        active: true,
        projectId: targetProject.id,
        projectName: targetProject.name,
        organizationId: phConn.organizationId,
        region: phConn.region,
        apiHost: phConn.apiHost,
        ingestHost: phConn.ingestHost,
        projectToken: sealedToken,
        ...(sealedPersonalKey ? { personalApiKey: sealedPersonalKey } : {}),
        ...(convexIntegrations.logsIntegrationId
          ? { convexLogsIntegrationId: convexIntegrations.logsIntegrationId }
          : {}),
        ...(convexIntegrations.errorsIntegrationId
          ? { convexErrorsIntegrationId: convexIntegrations.errorsIntegrationId }
          : {}),
        convexIntegrationsStatus: convexIntegrations.status,
        ...(convexIntegrations.note ? { convexIntegrationsNote: convexIntegrations.note } : {}),
        provisionedAt: Date.now(),
      };

      commitOutcome = await ctx.runMutation(internal.analytics.internal.commitPostHogProvision, {
        userId,
        appId,
        expectedConfigSeq: configSeq,
        expectedDirtyCount: dirtyBeforePush,
        ...(clearUncertainLogsRev !== undefined ? { clearUncertainLogsRev } : {}),
        ...(clearUncertainErrorsRev !== undefined ? { clearUncertainErrorsRev } : {}),
        posthog: savedPostHog,
      });

      if (commitOutcome === "committed" || commitOutcome === "stale") break;
      // Another stale writer incremented posthogRemoteDirtyCount while we were pushing: keep
      // touchedStreams (so any streams we just created remain tracked for in-place PATCH) and
      // re-push/re-sync once from fresh DB state.
    }

    if (commitOutcome === "dirty_retry") {
      return failWith({
        code: "posthog_error",
        title: "Analytics credentials need resync",
        message:
          "Concurrent analytics updates overlapped during setup. Run Sync to verify PostHog secrets and Convex Pro streams.",
        action: "retry",
      });
    }

    if (commitOutcome !== "committed") {
      const fresh = await rollbackSupersededSetup();
      return buildAnalyticsStatus(fresh ?? bundle);
    }

    const refreshed: AnalyticsBundle | null = await ctx.runQuery(
      internal.analytics.internal.getBundle,
      { userId, appId },
    );
    return buildAnalyticsStatus(refreshed ?? bundle);
  } catch (err) {
    if (pushedRemoteSecrets && !(await isStillCurrent())) {
      const fresh = await rollbackSupersededSetup();
      return buildAnalyticsStatus(fresh ?? bundle);
    }
    return failWith({
      code: "posthog_error",
      title: "PostHog provisioning failed",
      message: errorMessage(err, "Could not finish PostHog analytics setup. Retry in a moment."),
      action: "retry",
    });
  } finally {
    if (!keepProvisioningMarker) {
      await ctx
        .runMutation(internal.analytics.internal.clearProvisioningMarker, {
          userId,
          appId,
          expectedConfigSeq: configSeq,
        })
        .catch(() => {});
    }
  }
}

async function disableAnalyticsForApp(
  ctx: ActionCtx,
  opts: {
    userId: Id<"users">;
    appId: Id<"apps">;
    expectedConfigSeq?: number;
    keepError?: boolean;
  },
): Promise<AnalyticsStatusView> {
  const { userId, appId, expectedConfigSeq, keepError } = opts;
  const started = await ctx.runMutation(internal.analytics.internal.beginDisable, {
    userId,
    appId,
    ...(expectedConfigSeq !== undefined ? { expectedConfigSeq } : {}),
    ...(keepError ? { keepError: true } : {}),
  });

  const bundle: AnalyticsBundle | null = await ctx.runQuery(internal.analytics.internal.getBundle, {
    userId,
    appId,
  });
  ensure(bundle, "App not found.", 404);
  if (!started.proceed) {
    return buildAnalyticsStatus(bundle);
  }

  const configSeq = started.configSeq;
  const isStillCurrent = () =>
    ctx.runQuery(internal.analytics.internal.checkCurrentSeq, {
      userId,
      appId,
      expectedConfigSeq: configSeq,
      requireEnabled: false,
    });

  let clearedLogsId: string | undefined;
  let clearedErrorsId: string | undefined;
  let actualDeletedLogsId: string | undefined;
  let actualDeletedErrorsId: string | undefined;
  let failedLogsId: string | undefined;
  let failedErrorsId: string | undefined;
  let clearUncertainLogsRev: string | undefined;
  let clearUncertainErrorsRev: string | undefined;
  let touchedRemoteSecrets = false;
  let touchedUncertainCleanup = false;
  let touchedRemoteStreams: { logsIntegrationId?: string; errorsIntegrationId?: string } = {};
  const cleanupProblems: string[] = [];

  if (bundle.app.state.kind === "ready" && (await isStillCurrent())) {
    touchedRemoteSecrets = true;
    try {
      await pushPostHogSecretsToApp(ctx, userId, bundle, {
        projectToken: null,
        ingestHost: null,
        personalApiKey: null,
      });
    } catch (err) {
      cleanupProblems.push(
        `Secrets cleanup failed: ${errorMessage(err, "could not clear remote PostHog variables")}`,
      );
    }

    // Re-read fresh appConn right before stream removal so any stream IDs or uncertain outage
    // markers written by a concurrent worker are also discovered and never silently lost.
    const latestBundle: AnalyticsBundle | null = await ctx.runQuery(
      internal.analytics.internal.getBundle,
      { userId, appId },
    );
    const latestPh = latestBundle?.appConn?.posthog ?? bundle.appConn?.posthog ?? null;
    const uncertain = latestBundle?.appConn?.posthogUncertainStreams;
    const inspectedLogsRev = uncertain?.logs ? (uncertain.logsRev ?? "") : undefined;
    const inspectedErrorsRev = uncertain?.errors ? (uncertain.errorsRev ?? "") : undefined;
    const targetLogsId = latestPh?.convexLogsIntegrationId;
    const targetErrorsId = latestPh?.convexErrorsIntegrationId;
    const needStreamCleanup = Boolean(
      targetLogsId || targetErrorsId || uncertain?.logs || uncertain?.errors,
    );

    if (needStreamCleanup && (await isStillCurrent())) {
      touchedUncertainCleanup = Boolean(uncertain?.logs || uncertain?.errors);
      touchedRemoteStreams = {
        ...(targetLogsId ? { logsIntegrationId: targetLogsId } : {}),
        ...(targetErrorsId ? { errorsIntegrationId: targetErrorsId } : {}),
      };
      try {
        const [uncertainLogsTokens, uncertainErrorsTokens, currentProjectToken] = await Promise.all([
          unsealTokenList(userId, appId, uncertain?.logsTokens),
          unsealTokenList(userId, appId, uncertain?.errorsTokens),
          latestPh?.projectToken
            ? unsealSecret(userId, SCOPES.appPostHogToken(appId), latestPh.projectToken)
            : Promise.resolve(null),
        ]);
        const removed = await runWithConvexDeploymentAuth(
          userId,
          latestBundle ?? bundle,
          (tok, depName) =>
            removeConvexPostHogIntegrations(tok, depName, {
              logsIntegrationId: targetLogsId,
              errorsIntegrationId: targetErrorsId,
              uncertainLogs: Boolean(uncertain?.logs),
              uncertainErrors: Boolean(uncertain?.errors),
              uncertainLogsTokens,
              uncertainErrorsTokens,
              ...(currentProjectToken ? { projectToken: currentProjectToken } : {}),
            }),
          isStillCurrent,
        );
        if (removed.skipped) {
          if (!removed.aborted) {
            failedLogsId = targetLogsId;
            failedErrorsId = targetErrorsId;
            cleanupProblems.push(
              "Convex Pro stream cleanup skipped because no valid Convex token or deploy key was available.",
            );
          }
        } else if (removed.result.ok) {
          clearedLogsId = targetLogsId;
          clearedErrorsId = targetErrorsId;
          actualDeletedLogsId = removed.result.deletedLogsId ?? targetLogsId;
          actualDeletedErrorsId = removed.result.deletedErrorsId ?? targetErrorsId;
          clearUncertainLogsRev = inspectedLogsRev;
          clearUncertainErrorsRev = inspectedErrorsRev;
        } else {
          if (!removed.result.remainingLogsId) {
            clearedLogsId = targetLogsId;
            actualDeletedLogsId = removed.result.deletedLogsId ?? targetLogsId;
          }
          if (!removed.result.remainingErrorsId) {
            clearedErrorsId = targetErrorsId;
            actualDeletedErrorsId = removed.result.deletedErrorsId ?? targetErrorsId;
          }
          failedLogsId = removed.result.remainingLogsId;
          failedErrorsId = removed.result.remainingErrorsId;
          if (removed.result.resolvedUncertainLogs) {
            clearUncertainLogsRev = inspectedLogsRev;
          }
          if (removed.result.resolvedUncertainErrors) {
            clearUncertainErrorsRev = inspectedErrorsRev;
          }
          cleanupProblems.push(
            `Convex Pro stream removal failed: ${removed.result.error ?? "unknown error"}`,
          );
        }
      } catch (err) {
        failedLogsId = targetLogsId;
        failedErrorsId = targetErrorsId;
        cleanupProblems.push(
          `Convex Pro stream removal failed: ${errorMessage(err, "unexpected Convex deployment error")}`,
        );
      }
    }
  }

  const cleanupNote = cleanupProblems.length ? cleanupProblems.join(" ") : undefined;
  const cleanupError: AnalyticsError | undefined = cleanupNote
    ? {
        code: "cleanup_failed",
        title: "Analytics disabled, but remote cleanup needs retry",
        message: `${cleanupNote} Run Disable again to retry removing the remaining remote secrets or Convex Pro streams.`,
        action: "retry_cleanup",
        cliCommand: `disposabl analytics disable --app ${bundle.app.state.slug}`,
      }
    : undefined;

  const merged = await ctx.runMutation(internal.analytics.internal.mergeDisableCleanup, {
    userId,
    appId,
    expectedConfigSeq: configSeq,
    ...(clearedLogsId ? { deletedLogsId: clearedLogsId } : {}),
    ...(clearedErrorsId ? { deletedErrorsId: clearedErrorsId } : {}),
    ...(failedLogsId ? { failedLogsId } : {}),
    ...(failedErrorsId ? { failedErrorsId } : {}),
    ...(clearUncertainLogsRev !== undefined ? { clearUncertainLogsRev } : {}),
    ...(clearUncertainErrorsRev !== undefined ? { clearUncertainErrorsRev } : {}),
    ...(cleanupNote ? { cleanupNote } : {}),
    ...(cleanupError ? { cleanupError } : {}),
  });

  // If a newer enable won while this disable was clearing remote secrets or deleting streams,
  // immediately reconcile the winning active project's credentials & Pro streams back onto Convex/GitHub.
  if (
    !merged &&
    (touchedRemoteSecrets ||
      touchedUncertainCleanup ||
      touchedRemoteStreams.logsIntegrationId ||
      touchedRemoteStreams.errorsIntegrationId)
  ) {
    const reconciled = await reconcileRemoteAfterStaleWrite(ctx, {
      userId,
      appId,
      pushedRemoteSecrets: touchedRemoteSecrets,
      wroteClear: true,
      deletedStreams: {
        ...(actualDeletedLogsId ? { logsIntegrationId: actualDeletedLogsId } : {}),
        ...(actualDeletedErrorsId ? { errorsIntegrationId: actualDeletedErrorsId } : {}),
      },
      touchedStreams: touchedRemoteStreams,
      ...(touchedUncertainCleanup ? { touchedUncertainStreams: true } : {}),
    });
    return buildAnalyticsStatus(reconciled ?? bundle);
  }

  const refreshed: AnalyticsBundle | null = await ctx.runQuery(
    internal.analytics.internal.getBundle,
    { userId, appId },
  );
  return buildAnalyticsStatus(refreshed ?? bundle);
}

export const reconcileAfterAppSync = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    expectedConfigSeq: v.number(),
    pushedProjectId: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, expectedConfigSeq, pushedProjectId }) => {
    const fresh: AnalyticsBundle | null = await ctx.runQuery(
      internal.analytics.internal.getBundle,
      { userId, appId },
    );
    if (!fresh) return null;
    const stillUnchanged =
      fresh.app.features.includes("analytics") &&
      Boolean(fresh.appConn?.posthog?.active) &&
      (fresh.app.analyticsConfigSeq ?? 0) === expectedConfigSeq;
    if (stillUnchanged) return null;
    await reconcileRemoteAfterStaleWrite(ctx, {
      userId,
      appId,
      pushedRemoteSecrets: true,
      ...(pushedProjectId !== undefined ? { pushedProjectId } : {}),
    });
    return null;
  },
});

export const status = platform.internalQuery({
  platforms: true,
  description:
    "View an app's PostHog analytics status, linked PostHog project, and Convex Pro log/error stream integration status.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(analyticsStatusView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const bundle = await readAnalyticsBundle(ctx, userId, appId);
    return bundle ? buildAnalyticsStatus(bundle) : null;
  },
});

export const enable = platform.internalAction({
  platforms: true,
  description:
    "Enable PostHog analytics on a new or live app: provisions or links a PostHog project, syncs Convex/GitHub env vars, and automatically configures Convex Pro PostHog log & error streams.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    projectId: v.optional(v.number()),
    personalApiKey: v.optional(v.union(v.string(), v.null())),
  },
  returns: analyticsStatusView,
  handler: (ctx, args) =>
    provisionAnalyticsForApp(ctx, {
      userId: args.userId,
      appId: args.appId,
      projectId: args.projectId,
      personalApiKey: args.personalApiKey,
      ensureFeature: true,
      automatic: false,
    }),
});

export const preference = platform.internalQuery({
  platforms: { api: true, mcp: false },
  description: "Read the authenticated user's account-level analytics opt-out preference.",
  args: { userId: v.id("users") },
  returns: v.object({
    optedOut: v.union(v.boolean(), v.null()),
    userId: v.id("users"),
  }),
  handler: async (
    ctx,
    { userId },
  ): Promise<{ optedOut: boolean | null; userId: Id<"users"> }> => {
    const row = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    return {
      optedOut: typeof row?.analyticsOptOut === "boolean" ? row.analyticsOptOut : null,
      userId,
    };
  },
});

export const disable = platform.internalAction({
  platforms: true,
  description:
    "Disable PostHog analytics on an app: clears Convex/GitHub PostHog variables and removes managed Convex Pro PostHog integrations while keeping historical data intact in PostHog.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: analyticsStatusView,
  handler: (ctx, { userId, appId }) => disableAnalyticsForApp(ctx, { userId, appId }),
});

export const disableScheduled = internalAction({
  args: { userId: v.id("users"), appId: v.id("apps"), expectedConfigSeq: v.number() },
  returns: v.null(),
  handler: async (ctx, { userId, appId, expectedConfigSeq }) => {
    try {
      await disableAnalyticsForApp(ctx, { userId, appId, expectedConfigSeq });
    } catch (err) {
      console.warn(`[analytics] disableScheduled failed for app ${appId}:`, err);
    }
    return null;
  },
});

export const syncIntegrations = platform.internalAction({
  platforms: true,
  description:
    "Re-sync PostHog secrets and Convex Pro PostHog Logs & Error Tracking integrations for an app.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: analyticsStatusView,
  handler: (ctx, { userId, appId }) =>
    provisionAnalyticsForApp(ctx, {
      userId,
      appId,
      ensureFeature: false,
      automatic: false,
    }),
});

export const listProjects = platform.internalAction({
  platforms: true,
  description:
    "List existing PostHog projects in your connected PostHog organization so you can link an existing project to an app.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: posthogProjectsListView,
  handler: async (ctx, { userId, appId }): Promise<PostHogProjectsListView> => {
    const bundle: AnalyticsBundle | null = await ctx.runQuery(
      internal.analytics.internal.getBundle,
      { userId, appId },
    );
    ensure(bundle, "App not found.", 404);
    const phConn = bundle.account?.posthog;
    ensure(
      phConn,
      'PostHog is not connected. Call connections/startFlow with provider="posthog" first.',
      400,
    );

    const phConnRef: PostHogConnRef = { current: phConn };
    let token = await resolvePostHogToken(ctx, userId, phConnRef);
    ensure(token, "PostHog authorization expired. Reconnect PostHog.", 401);

    let listed = await listPostHogProjects(
      phConnRef.current.apiHost,
      token,
      phConnRef.current.organizationId,
    );
    if (!listed.ok && listed.status === 401) {
      const refreshed = await resolvePostHogToken(ctx, userId, phConnRef, true);
      if (refreshed) {
        token = refreshed;
        listed = await listPostHogProjects(
          phConnRef.current.apiHost,
          token,
          phConnRef.current.organizationId,
        );
      }
    }
    if (!listed.ok) {
      throw new ConvexError(listed.message);
    }
    return {
      organizationName: phConnRef.current.organizationName,
      region: phConnRef.current.region,
      projects: listed.projects
        .filter((p) => !p.isDemo)
        .map((p) => ({ id: p.id, name: p.name })),
    };
  },
});

export const configureGeneratedApp = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    configSeq: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, configSeq }) => {
    try {
      await provisionAnalyticsForApp(ctx, {
        userId,
        appId,
        ensureFeature: false,
        automatic: true,
        expectedConfigSeq: configSeq,
      });
    } catch (err) {
      console.warn(`[analytics] configureGeneratedApp failed for app ${appId}:`, err);
    }
    return null;
  },
});

export const resumePendingApps = internalAction({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const claimed = await ctx.runMutation(internal.analytics.internal.claimPendingApps, {
      userId,
    });
    for (const { appId, configSeq } of claimed) {
      try {
        await provisionAnalyticsForApp(ctx, {
          userId,
          appId,
          ensureFeature: false,
          automatic: true,
          expectedConfigSeq: configSeq,
        });
      } catch (err) {
        console.warn(`[analytics] resumePendingApps failed for app ${appId}:`, err);
      }
    }
    return null;
  },
});
