import { vOnCompleteArgs, Workpool } from "@convex-dev/workpool";
import { v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { runAppSync } from "../connections/internal";
import { internalMutation } from "../functions";
import {
  createConvexProject,
  findExistingConvexProject,
  mintConvexDeployKeys,
  resolveConvexProject,
  verifyConvexToken,
} from "../lib/convex";
import { convexErrorMessage, HttpError, sealSecret } from "../lib/core";
import { SCOPES } from "../lib/crypto";
import { createGithubRepo } from "../lib/github";
import { sealAndroidKeystore } from "../lib/google";
import { appMachine } from "../machines";
import { bumpAnalyticsConfigSeq } from "../analytics/internal";
import { bumpNotificationConfigSeq } from "../notifications/internal";
import { appConvexInfo, appErrorCode, appStage } from "../states";
import { hasCustomGoogleServices, upsertAppConn } from "./access";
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
const defaultErrorCode = (s: Stage): ErrorCode =>
  s === "creating_github"
    ? "github_error"
    : s === "creating_convex"
      ? "convex_error"
      : "secrets_sync_error";
const appProvisioningPool = new Workpool(components.appProvisioning, {
  maxParallelism: 10,
  retryActionsByDefault: true,
  defaultRetryBehavior: { maxAttempts: 3, initialBackoffMs: 1_000, base: 2 },
});

async function loadStep<S extends Stage>(
  ctx: ActionCtx,
  appId: Id<"apps">,
  stage: S,
  opSeq: number,
) {
  const data = await ctx.runQuery(internal.apps.internal.getWorkerContext, { appId });
  return data && data.app.state.kind === stage && data.app.state.opSeq === opSeq
    ? { ...data, st: data.app.state as Extract<Doc<"apps">["state"], { kind: S }> }
    : null;
}
async function verifyConvexStep(
  userId: Id<"users">,
  convex: Doc<"connections">["convex"],
  expectedTeamId?: number,
  missingMsg = "Convex connection changed or was disconnected. Reconnect Convex via connections/startFlow to resume.",
) {
  if (!convex || (expectedTeamId !== undefined && convex.teamId !== expectedTeamId))
    return { ok: false as const, out: fail("convex_auth_revoked", missingMsg) };
  const res = await verifyConvexToken(userId, convex);
  return res.ok
    ? { ok: true as const, token: res.data }
    : { ok: false as const, out: fail(res.errorCode, res.message) };
}

export const enqueueStep = internalMutation({
  args: { appId: v.id("apps"), stage: appStage, opSeq: v.number() },
  returns: v.null(),
  handler: async (ctx, { appId, stage, opSeq }) => {
    const worker = {
      creating_github: internal.apps.workers.provisionGithub,
      creating_convex: internal.apps.workers.provisionConvex,
      syncing_secrets: internal.apps.workers.provisionSecrets,
    }[stage];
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
    const step = await loadStep(ctx, appId, "creating_github", opSeq);
    if (!step) return { kind: "noop" };
    const { app, account, st } = step;
    if (
      !account?.github ||
      account.github.installationId !== st.githubInstallationId ||
      account.github.owner !== st.githubOwner
    )
      return fail(
        "github_auth_revoked",
        "GitHub connection changed or was disconnected. Reconnect GitHub via connections/startFlow to resume.",
      );
    const cx = await verifyConvexStep(app.userId, account.convex, st.convexTeamId);
    if (!cx.ok) return cx.out;
    const gh = account.github,
      { githubRepositoryIds } = await ctx.runQuery(internal.apps.internal.usedProviderIds, {
        userId: app.userId,
      });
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
    return repo.ok
      ? { kind: "github_created", repositoryId: repo.repositoryId }
      : repo.kind === "slug_taken"
        ? { kind: "slug_taken" }
        : fail(repo.errorCode, repo.message);
  },
});

export const provisionConvex = internalAction({
  args: { appId: v.id("apps"), opSeq: v.number() },
  returns: workerOutcome,
  handler: async (ctx, { appId, opSeq }): Promise<WorkerOutcome> => {
    const step = await loadStep(ctx, appId, "creating_convex", opSeq);
    if (!step) return { kind: "noop" };
    const { app, account, st } = step,
      cx = await verifyConvexStep(app.userId, account?.convex, st.convexTeamId);
    if (!cx.ok) return cx.out;
    let clearedDeleted = false;
    if (st.convexPendingProjectId !== undefined) {
      const resolved = await resolveConvexProject(
        cx.token,
        st.convexTeamId,
        st.convexPendingProjectId,
      );
      if (resolved.ok) return { kind: "convex_created", convex: resolved.data };
      if (!(
        resolved.status === 404 ||
        (resolved.status === 400 && /not\s*found|deleted/i.test(resolved.message))
      ))
        return fail(resolved.errorCode, resolved.message);
      if (
        !(await ctx.runMutation(internal.apps.internal.markConvexProgress, {
          appId: app._id,
          opSeq,
          clearPendingProject: true,
          attemptedAt: Date.now(),
        }))
      )
        return { kind: "noop" };
      clearedDeleted = true;
    }
    if (!clearedDeleted) {
      if (st.convexAttemptedAt !== undefined) {
        const { convexProjectIds } = await ctx.runQuery(internal.apps.internal.usedProviderIds, {
          userId: app.userId,
        });
        const existing = await findExistingConvexProject(
          cx.token,
          st.convexTeamId,
          st.slug,
          st.convexAttemptedAt,
          new Set(convexProjectIds),
        );
        if (existing) return { kind: "convex_created", convex: existing };
      } else if (
        !(await ctx.runMutation(internal.apps.internal.markConvexProgress, {
          appId: app._id,
          opSeq,
          attemptedAt: Date.now(),
        }))
      )
        return { kind: "noop" };
    }
    const created = await createConvexProject(cx.token, st.convexTeamId, st.slug);
    if (!created.ok) return fail(created.errorCode, created.message);
    if (
      !created.data.deploymentName &&
      !(await ctx.runMutation(internal.apps.internal.markConvexProgress, {
        appId: app._id,
        opSeq,
        pendingProjectId: created.data.projectId,
      }))
    )
      return { kind: "noop" };
    const resolved = await resolveConvexProject(
      cx.token,
      st.convexTeamId,
      created.data.projectId,
      created.data.deploymentName,
    );
    return resolved.ok
      ? { kind: "convex_created", convex: resolved.data }
      : fail(resolved.errorCode, resolved.message);
  },
});

export const provisionSecrets = internalAction({
  args: { appId: v.id("apps"), opSeq: v.number() },
  returns: workerOutcome,
  handler: async (ctx, { appId, opSeq }): Promise<WorkerOutcome> => {
    const step = await loadStep(ctx, appId, "syncing_secrets", opSeq);
    if (!step) return { kind: "noop" };
    const { app, account, appConn, secrets, st } = step,
      existing = new Set(secrets.map((s) => s.name));
    const [needDeployKey, needPreviewKey, needOtaKey] = [
      !existing.has("CONVEX_DEPLOY_KEY"),
      !existing.has("CONVEX_DEPLOY_KEY_PREVIEW"),
      !existing.has("OTA_SIGNING_KEY_PEM"),
    ];
    const needAndroidKeystore = app.platforms.includes("android") && !appConn?.androidKeystore;
    const newSecrets: Array<{ name: string; value: string; target: "github" }> = [];
    if (needDeployKey || needPreviewKey) {
      const cx = await verifyConvexStep(
        app.userId,
        account?.convex,
        undefined,
        "Convex is disconnected. Reconnect Convex via connections/startFlow to mint deploy keys.",
      );
      if (!cx.ok) return cx.out;
      const minted = await mintConvexDeployKeys(cx.token, st.convex, {
        prod: needDeployKey,
        preview: needPreviewKey,
      });
      if (!minted.ok) return fail(minted.errorCode, minted.message);
      if (minted.data.deployKey)
        newSecrets.push({
          name: "CONVEX_DEPLOY_KEY",
          value: minted.data.deployKey,
          target: "github",
        });
      if (minted.data.previewDeployKey)
        newSecrets.push({
          name: "CONVEX_DEPLOY_KEY_PREVIEW",
          value: minted.data.previewDeployKey,
          target: "github",
        });
    }
    let generatedKeystore: { alias: string; base64: string; password: string } | undefined;
    if (needOtaKey || needAndroidKeystore) {
      const gen: {
        otaPem?: string;
        androidKeystore?: { alias: string; base64: string; password: string };
      } = await ctx.runAction(internal.lib.secretsNode.generateAppKeys, {
        ota: needOtaKey,
        androidKeystore: needAndroidKeystore,
      });
      if (gen.otaPem)
        newSecrets.push({ name: "OTA_SIGNING_KEY_PEM", value: gen.otaPem, target: "github" });
      generatedKeystore = gen.androidKeystore;
    }
    const sealedRows = await Promise.all(
      newSecrets.map(async (s) => ({
        name: s.name,
        value: await sealSecret(app.userId, SCOPES.appSecret(app._id, s.name), s.value),
        target: s.target,
      })),
    );
    const sealedKeystore = generatedKeystore
      ? await sealAndroidKeystore(app.userId, app._id, generatedKeystore)
      : undefined;
    if (
      !(await ctx.runMutation(internal.apps.internal.saveGeneratedKeys, {
        appId: app._id,
        opSeq,
        secrets: sealedRows,
        ...(sealedKeystore && { androidKeystore: sealedKeystore }),
      }))
    )
      return { kind: "noop" };
    try {
      await runAppSync(ctx, app.userId, app._id);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const msg = convexErrorMessage(err) ?? "Secret sync failed.";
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
      await appMachine.trySend(
        ctx,
        appId,
        next
          ? { type: "GITHUB_SLUG_TAKEN", opSeq, nextSlug: next.slug, nextAttempt: next.attempt }
          : {
              type: "STEP_FAILED",
              opSeq,
              retryable: false,
              errorCode: "slug_exhausted",
              errorMessage: `All slug variants for "${app.name}" are already taken on GitHub or Disposabl. Choose a different app name.`,
            },
      );
      return null;
    }
    if (out.kind === "github_created") {
      await appMachine.trySend(ctx, appId, {
        type: "GITHUB_CREATED",
        opSeq,
        repositoryId: out.repositoryId,
      });
      return null;
    }
    if (out.kind === "convex_created") {
      await appMachine.trySend(ctx, appId, { type: "CONVEX_CREATED", opSeq, convex: out.convex });
      return null;
    }
    if (out.kind === "secrets_synced") {
      if (
        (await appMachine.trySend(ctx, appId, { type: "SECRETS_SYNCED", opSeq })).status === "done"
      ) {
        const ready = await ctx.db.get("apps", appId);
        if (ready?.features.includes("notifications"))
          await ctx.scheduler.runAfter(0, internal.notifications.internal.configureGeneratedApp, {
            userId: ready.userId,
            appId,
            configSeq: await bumpNotificationConfigSeq(ctx, appId),
          });
        if (ready?.features.includes("analytics")) {
          const analyticsSeq = await bumpAnalyticsConfigSeq(ctx, appId);
          await upsertAppConn(ctx, appId, {
            posthogProvisioning: { configSeq: analyticsSeq, expiresAt: Date.now() + 120_000 },
          });
          await ctx.scheduler.runAfter(0, internal.analytics.internal.configureGeneratedApp, {
            userId: ready.userId,
            appId,
            configSeq: analyticsSeq,
          });
        }
        const [row, hasCustomGs] = await Promise.all([
          ctx.db
            .query("notificationProviders")
            .withIndex("by_app_and_provider", (q) =>
              q.eq("appId", appId).eq("provider", "androidPush"),
            )
            .unique(),
          hasCustomGoogleServices(ctx, appId),
        ]);
        if (row?.state.kind === "ready" && !hasCustomGs)
          await ctx.scheduler.runAfter(0, internal.notifications.internal.reconcileAndroidSecret, {
            providerId: row._id,
            opSeq: row.state.opSeq,
          });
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
