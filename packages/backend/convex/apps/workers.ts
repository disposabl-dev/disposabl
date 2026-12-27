import { vOnCompleteArgs, Workpool } from "@convex-dev/workpool";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalAction } from "../_generated/server";
import { internalMutation } from "../functions";
import { HttpError, sealSecret } from "../lib/core";
import { appMachine } from "../machines";
import { bumpNotificationConfigSeq } from "../notifications/internal";
import { appConvexInfo, appErrorCode, appStage } from "../states";
import { runAppSync } from "../connections/internal";
import { createConvexProject, findExistingConvexProject, mintConvexDeployKeys, resolveConvexProject, verifyConvexToken } from "../lib/convex";
import { SCOPES } from "../lib/crypto";
import { createGithubRepo } from "../lib/github";
import { sealAndroidKeystore } from "../lib/google";
import { allocateSlug } from "./internal";

type ErrorCode = Infer<typeof appErrorCode>;
type Stage = Infer<typeof appStage>;

const workerOutcome = v.union(
  v.object({ kind: v.literal("noop") }),
  v.object({ kind: v.literal("slug_taken") }),
  v.object({ kind: v.literal("github_created"), repositoryId: v.number() }),
  v.object({ kind: v.literal("convex_created"), convex: appConvexInfo }),
  v.object({ kind: v.literal("secrets_synced") }),
  v.object({
    kind: v.literal("failed"),
    retryable: v.boolean(),
    errorCode: appErrorCode,
    errorMessage: v.string(),
  }),
);
type WorkerOutcome = Infer<typeof workerOutcome>;

const fail = (errorCode: ErrorCode, errorMessage: string, retryable = false): WorkerOutcome => ({
  kind: "failed",
  retryable,
  errorCode,
  errorMessage,
});

const defaultErrorCode = (stage: Stage): ErrorCode =>
  stage === "creating_github" ? "github_error" : stage === "creating_convex" ? "convex_error" : "secrets_sync_error";

const appProvisioningPool = new Workpool(components.appProvisioning, {
  maxParallelism: 10,
  retryActionsByDefault: true,
  defaultRetryBehavior: { maxAttempts: 3, initialBackoffMs: 1_000, base: 2 },
});

export const enqueueStep = internalMutation({
  args: { appId: v.id("apps"), stage: appStage, opSeq: v.number() },
  returns: v.null(),
  handler: async (ctx, { appId, stage, opSeq }) => {
    const worker =
      stage === "creating_github"
        ? internal.apps.workers.provisionGithub
        : stage === "creating_convex"
          ? internal.apps.workers.provisionConvex
          : internal.apps.workers.provisionSecrets;
    await appProvisioningPool.enqueueAction(
      ctx,
      worker,
      { appId, opSeq },
      { onComplete: internal.apps.workers.onStepComplete, context: { appId, stage, opSeq } },
    );
    return null;
  },
});

export const provisionGithub = internalAction({
  args: { appId: v.id("apps"), opSeq: v.number() },
  returns: workerOutcome,
  handler: async (ctx, { appId, opSeq }): Promise<WorkerOutcome> => {
    const data = await ctx.runQuery(internal.apps.internal.getWorkerContext, { appId });
    if (!data) return { kind: "noop" };
    const { app, account } = data;
    const st = app.state;
    if (st.kind !== "creating_github" || st.opSeq !== opSeq) return { kind: "noop" };

    if (!account?.github || account.github.installationId !== st.githubInstallationId || account.github.owner !== st.githubOwner) {
      return fail("github_auth_revoked", "GitHub connection changed or was disconnected. Reconnect GitHub via connections/startFlow to resume.");
    }
    if (!account.convex || account.convex.teamId !== st.convexTeamId) {
      return fail("convex_auth_revoked", "Convex connection changed or was disconnected. Reconnect Convex via connections/startFlow to resume.");
    }

    // Verify Convex token before creating a GitHub repo so revoked Convex tokens fail fast.
    const cxCheck = await verifyConvexToken(app.userId, account.convex);
    if (!cxCheck.ok) return fail(cxCheck.errorCode, cxCheck.message);

    const gh = account.github;
    const { githubRepositoryIds } = await ctx.runQuery(internal.apps.internal.usedProviderIds, { userId: app.userId });
    const repo = await createGithubRepo(
      app.userId,
      gh,
      st.slug,
      async (tokens) => {
        await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
          userId: app.userId,
          installationId: gh.installationId,
          ...tokens,
        });
      },
      { appId: app._id, excludeRepositoryIds: new Set(githubRepositoryIds) },
    );
    if (repo.ok) return { kind: "github_created", repositoryId: repo.repositoryId };
    if (repo.kind === "slug_taken") return { kind: "slug_taken" };
    return fail(repo.errorCode, repo.message);
  },
});

export const provisionConvex = internalAction({
  args: { appId: v.id("apps"), opSeq: v.number() },
  returns: workerOutcome,
  handler: async (ctx, { appId, opSeq }): Promise<WorkerOutcome> => {
    const data = await ctx.runQuery(internal.apps.internal.getWorkerContext, { appId });
    if (!data) return { kind: "noop" };
    const { app, account } = data;
    const st = app.state;
    if (st.kind !== "creating_convex" || st.opSeq !== opSeq) return { kind: "noop" };

    if (!account?.convex || account.convex.teamId !== st.convexTeamId) {
      return fail("convex_auth_revoked", "Convex connection changed or was disconnected. Reconnect Convex via connections/startFlow to resume.");
    }
    const tokenRes = await verifyConvexToken(app.userId, account.convex);
    if (!tokenRes.ok) return fail(tokenRes.errorCode, tokenRes.message);

    // 1. If an earlier attempt already received a projectId before deployment lookup failed, resolve that exact ID directly.
    //    If the project was deleted externally (404 / not found), clear the stale ID and fall through to create a fresh project.
    let clearedDeletedProject = false;
    if (st.convexPendingProjectId !== undefined) {
      const resolved = await resolveConvexProject(tokenRes.data, st.convexTeamId, st.convexPendingProjectId);
      if (resolved.ok) return { kind: "convex_created", convex: resolved.data };
      const projectDeleted =
        resolved.status === 404 || (resolved.status === 400 && /not\s*found|deleted/i.test(resolved.message));
      if (!projectDeleted) return fail(resolved.errorCode, resolved.message);
      const cleared = await ctx.runMutation(internal.apps.internal.markConvexProgress, {
        appId: app._id,
        opSeq,
        clearPendingProject: true,
        attemptedAt: Date.now(),
      });
      if (!cleared) return { kind: "noop" };
      clearedDeletedProject = true;
    }

    // 2. Only run name-based recovery when a prior create_project call had an uncertain outcome (network/5xx/timeout),
    //    bounded to that specific attempt's timestamp rather than app._creationTime.
    if (!clearedDeletedProject) {
      if (st.convexAttemptedAt !== undefined) {
        const { convexProjectIds } = await ctx.runQuery(internal.apps.internal.usedProviderIds, { userId: app.userId });
        const existing = await findExistingConvexProject(tokenRes.data, st.convexTeamId, st.slug, st.convexAttemptedAt, new Set(convexProjectIds));
        if (existing) return { kind: "convex_created", convex: existing };
      } else {
        const marked = await ctx.runMutation(internal.apps.internal.markConvexProgress, {
          appId: app._id,
          opSeq,
          attemptedAt: Date.now(),
        });
        if (!marked) return { kind: "noop" };
      }
    }

    const created = await createConvexProject(tokenRes.data, st.convexTeamId, st.slug);
    if (!created.ok) return fail(created.errorCode, created.message);
    if (!created.data.deploymentName) {
      const recorded = await ctx.runMutation(internal.apps.internal.markConvexProgress, {
        appId: app._id,
        opSeq,
        pendingProjectId: created.data.projectId,
      });
      if (!recorded) return { kind: "noop" };
    }
    const resolved = await resolveConvexProject(tokenRes.data, st.convexTeamId, created.data.projectId, created.data.deploymentName);
    if (!resolved.ok) return fail(resolved.errorCode, resolved.message);
    return { kind: "convex_created", convex: resolved.data };
  },
});

export const provisionSecrets = internalAction({
  args: { appId: v.id("apps"), opSeq: v.number() },
  returns: workerOutcome,
  handler: async (ctx, { appId, opSeq }): Promise<WorkerOutcome> => {
    const data: {
      app: Doc<"apps">;
      account: Doc<"connections"> | null;
      appConn: Doc<"appConnections"> | null;
      secrets: Doc<"appSecrets">[];
    } | null = await ctx.runQuery(internal.apps.internal.getWorkerContext, { appId });
    if (!data) return { kind: "noop" };
    const { app, account, appConn, secrets } = data;
    const st = app.state;
    if (st.kind !== "syncing_secrets" || st.opSeq !== opSeq) return { kind: "noop" };

    const existingNames = new Set(secrets.map((s) => s.name));
    const needDeployKey = !existingNames.has("CONVEX_DEPLOY_KEY");
    const needPreviewKey = !existingNames.has("CONVEX_DEPLOY_KEY_PREVIEW");
    const needOtaKey = !existingNames.has("OTA_SIGNING_KEY_PEM");
    const needAndroidKeystore = app.platforms.includes("android") && !appConn?.androidKeystore;

    const newSecrets: Array<{ name: string; value: string; target: "github" }> = [];
    if (needDeployKey || needPreviewKey) {
      if (!account?.convex) {
        return fail("convex_auth_revoked", "Convex is disconnected. Reconnect Convex via connections/startFlow to mint deploy keys.");
      }
      const tokenRes = await verifyConvexToken(app.userId, account.convex);
      if (!tokenRes.ok) return fail(tokenRes.errorCode, tokenRes.message);
      const minted = await mintConvexDeployKeys(tokenRes.data, st.convex, { prod: needDeployKey, preview: needPreviewKey });
      if (!minted.ok) return fail(minted.errorCode, minted.message);
      if (minted.data.deployKey) newSecrets.push({ name: "CONVEX_DEPLOY_KEY", value: minted.data.deployKey, target: "github" });
      if (minted.data.previewDeployKey) {
        newSecrets.push({ name: "CONVEX_DEPLOY_KEY_PREVIEW", value: minted.data.previewDeployKey, target: "github" });
      }
    }

    let generatedKeystore: { alias: string; base64: string; password: string } | undefined;
    if (needOtaKey || needAndroidKeystore) {
      const generated: { otaPem?: string; androidKeystore?: { alias: string; base64: string; password: string } } =
        await ctx.runAction(internal.lib.secretsNode.generateAppKeys, {
          ota: needOtaKey,
          androidKeystore: needAndroidKeystore,
        });
      if (generated.otaPem) newSecrets.push({ name: "OTA_SIGNING_KEY_PEM", value: generated.otaPem, target: "github" });
      generatedKeystore = generated.androidKeystore;
    }

    // Write-ahead with opSeq fencing: atomically verify opSeq and persist any newly generated keys once before syncing.
    const sealedRows = await Promise.all(
      newSecrets.map(async (s) => ({
        name: s.name,
        value: await sealSecret(app.userId, SCOPES.appSecret(app._id, s.name), s.value),
        target: s.target,
      })),
    );
    const sealedKeystore = generatedKeystore ? await sealAndroidKeystore(app.userId, app._id, generatedKeystore) : undefined;
    const persisted = await ctx.runMutation(internal.apps.internal.saveGeneratedKeys, {
      appId: app._id,
      opSeq,
      secrets: sealedRows,
      ...(sealedKeystore ? { androidKeystore: sealedKeystore } : {}),
    });
    if (!persisted) return { kind: "noop" };

    try {
      await runAppSync(ctx, app.userId, app._id);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const msg = err instanceof ConvexError && typeof err.data === "string" ? err.data : "Secret sync failed.";
      if (/unavailable|rate limit|retry later/i.test(msg)) throw new HttpError(msg, 502);
      return fail("secrets_sync_error", msg);
    }
    return { kind: "secrets_synced" };
  },
});

export const onStepComplete = internalMutation({
  args: vOnCompleteArgs(v.object({ appId: v.id("apps"), stage: appStage, opSeq: v.number() })),
  returns: v.null(),
  handler: async (ctx, { context: { appId, stage, opSeq }, result }) => {
    if (result.kind === "canceled") return null;
    if (result.kind === "failed") {
      await appMachine.trySend(ctx, appId, {
        type: "STEP_FAILED",
        opSeq,
        retryable: true,
        errorCode: defaultErrorCode(stage),
        errorMessage: result.error.slice(0, 500),
      });
      return null;
    }

    const out = result.returnValue as WorkerOutcome | undefined;
    if (!out || out.kind === "noop") return null;

    if (out.kind === "slug_taken") {
      const app = await ctx.db.get("apps", appId);
      if (!app || app.state.kind !== "creating_github" || app.state.opSeq !== opSeq) return null;
      const next = await allocateSlug(ctx, app.name, app.state.slugAttempt + 1);
      if (!next) {
        await appMachine.trySend(ctx, appId, {
          type: "STEP_FAILED",
          opSeq,
          retryable: false,
          errorCode: "slug_exhausted",
          errorMessage: `All slug variants for "${app.name}" are already taken on GitHub or Disposabl. Choose a different app name.`,
        });
        return null;
      }
      await appMachine.trySend(ctx, appId, {
        type: "GITHUB_SLUG_TAKEN",
        opSeq,
        nextSlug: next.slug,
        nextAttempt: next.attempt,
      });
      return null;
    }

    if (out.kind === "github_created") {
      await appMachine.trySend(ctx, appId, { type: "GITHUB_CREATED", opSeq, repositoryId: out.repositoryId });
      return null;
    }
    if (out.kind === "convex_created") {
      await appMachine.trySend(ctx, appId, { type: "CONVEX_CREATED", opSeq, convex: out.convex });
      return null;
    }
    if (out.kind === "secrets_synced") {
      const res = await appMachine.trySend(ctx, appId, { type: "SECRETS_SYNCED", opSeq });
      if (res.status === "done") {
        const ready = await ctx.db.get("apps", appId);
        if (ready?.features.includes("notifications")) {
          const configSeq = await bumpNotificationConfigSeq(ctx, appId);
          await ctx.scheduler.runAfter(0, internal.notifications.internal.configureGeneratedApp, { userId: ready.userId, appId, configSeq });
        }
        const [row, customGs] = await Promise.all([
          ctx.db.query("notificationProviders").withIndex("by_app_and_provider", (q) => q.eq("appId", appId).eq("provider", "androidPush")).unique(),
          ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", "GOOGLE_SERVICES_JSON")).unique(),
        ]);
        if (row?.state.kind === "ready" && !(customGs && customGs.target !== "convex")) {
          await ctx.scheduler.runAfter(0, internal.notifications.internal.reconcileAndroidSecret, { providerId: row._id, opSeq: row.state.opSeq });
        }
      }
      return null;
    }
    await appMachine.trySend(ctx, appId, {
      type: "STEP_FAILED",
      opSeq,
      retryable: out.retryable,
      errorCode: out.errorCode,
      errorMessage: out.errorMessage,
    });
    return null;
  },
});
