import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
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
import { appOrigin, convexSiteOrigin, ensure, errorMessage, sealSecret, unsealSecret } from "../lib/core";
import { SCOPES } from "../lib/crypto";
import { primaryVerifiedDomain } from "../lib/domains";
import { appGithub, resolveGithubInstallationId, syncGithubSecrets } from "../lib/github";
import {
  configurePostHogProjectSettings,
  createPostHogProject,
  getPostHogProject,
  listPostHogProjects,
  resolvePostHogAccessToken,
  type PostHogConn,
  type PostHogProjectSummary,
} from "../lib/posthog";
import schema, { posthogAppConnection } from "../schema";
import { posthogIntegrationsStatus, posthogRegion } from "../states";

const posthogProjectChoice = v.object({
  id: v.number(),
  name: v.string(),
});

export const analyticsErrorCode = v.union(
  v.literal("posthog_not_connected"),
  v.literal("posthog_project_limit"),
  v.literal("posthog_auth_revoked"),
  v.literal("posthog_permission_denied"),
  v.literal("posthog_error"),
  v.literal("app_not_ready"),
);

export const analyticsErrorView = v.object({
  code: analyticsErrorCode,
  title: v.string(),
  message: v.string(),
  action: v.union(
    v.literal("connect_posthog"),
    v.literal("upgrade_or_link_project"),
    v.literal("retry"),
  ),
  connectUrl: v.optional(v.string()),
  connectUrlError: v.optional(v.string()),
  billingUrl: v.optional(v.string()),
  limitTier: v.optional(v.union(v.literal("free"), v.literal("pay_as_you_go"), v.literal("other"))),
  projectLimit: v.optional(v.number()),
  existingProjects: v.optional(v.array(posthogProjectChoice)),
  cliCommand: v.optional(v.string()),
});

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

type AnalyticsBundle = {
  app: Doc<"apps">;
  account: Doc<"connections"> | null;
  appConn: Doc<"appConnections"> | null;
  secrets: Doc<"appSecrets">[];
  appUrls: string[];
};

function buildAnalyticsStatus(
  bundle: Pick<AnalyticsBundle, "app" | "account" | "appConn">,
  error?: Infer<typeof analyticsErrorView>,
): AnalyticsStatusView {
  const { app, account, appConn } = bundle;
  const featureEnabled = app.features.includes("analytics");
  const phConn = account?.posthog ?? null;
  const phApp = appConn?.posthog ?? null;
  const enabled = featureEnabled && Boolean(phApp);

  const status: AnalyticsStatusView["status"] = enabled
    ? "enabled"
    : featureEnabled
      ? phConn
        ? "needs_attention"
        : "pending_connection"
      : "disabled";

  const integStatus = enabled
    ? (phApp?.convexIntegrationsStatus ?? "skipped")
    : "skipped";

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

export const setAnalyticsFeature = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), enabled: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, enabled }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    const has = app.features.includes("analytics");
    if (has === enabled) return false;
    const next = enabled
      ? [...app.features, "analytics" as const]
      : app.features.filter((f) => f !== "analytics");
    await ctx.db.patch("apps", appId, { features: next });
    return true;
  },
});

export const savePostHogApp = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    posthog: posthogAppConnection,
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, posthog }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    await upsertAppConn(ctx, appId, { posthog });
    return null;
  },
});

export const listPendingApps = internalQuery({
  args: { userId: v.id("users") },
  returns: v.array(v.id("apps")),
  handler: async (ctx, { userId }) => {
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", "ready"))
      .collect();
    const pending: Id<"apps">[] = [];
    for (const app of apps) {
      if (!app.features.includes("analytics")) continue;
      const appConn = await readAppConn(ctx, app._id);
      if (!appConn?.posthog) pending.push(app._id);
    }
    return pending;
  },
});

async function resolvePostHogToken(
  ctx: ActionCtx,
  userId: Id<"users">,
  conn: PostHogConn,
  forceRefresh = false,
): Promise<string | null> {
  return resolvePostHogAccessToken(
    userId,
    conn,
    async (update) => {
      await ctx.runMutation(internal.connections.internal.updatePostHogTokens, {
        userId,
        organizationId: conn.organizationId,
        expectedAccessToken: conn.accessToken,
        ...update,
      });
    },
    { forceRefresh },
  );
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

async function resolveConvexDeploymentAuthToken(
  userId: Id<"users">,
  bundle: AnalyticsBundle,
): Promise<{ token: string; deploymentName: string } | null> {
  const cx = appConvex(bundle.app);
  if (!cx) return null;
  if (bundle.account?.convex) {
    const verified = await verifyConvexToken(userId, bundle.account.convex);
    if (verified.ok) {
      return { token: verified.data, deploymentName: cx.deploymentName };
    }
  }
  try {
    const deployKey = await resolveDeployKey(
      userId,
      bundle.app,
      bundle.account,
      bundle.secrets,
    );
    return { token: deployKey, deploymentName: cx.deploymentName };
  } catch {
    return null;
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
    tasks.push(
      syncConvexEnvVars(userId, bundle.app, bundle.account, bundle.secrets, cxChanges),
    );
  }
  if (canSyncGithub) {
    tasks.push(syncGithubSecrets(ctx, bundle.app, bundle.account, ghChanges));
  }
  await Promise.all(tasks);
}

async function provisionAnalyticsForApp(
  ctx: ActionCtx,
  opts: {
    userId: Id<"users">;
    appId: Id<"apps">;
    projectId?: number;
    personalApiKey?: string | null;
    ensureFeature?: boolean;
  },
): Promise<AnalyticsStatusView> {
  const { userId, appId, projectId, personalApiKey, ensureFeature = true } = opts;
  const bundle: AnalyticsBundle | null = await ctx.runQuery(
    internal.analytics.internal.getBundle,
    { userId, appId },
  );
  ensure(bundle, "App not found.", 404);

  if (ensureFeature && !bundle.app.features.includes("analytics")) {
    await ctx.runMutation(internal.analytics.internal.setAnalyticsFeature, {
      userId,
      appId,
      enabled: true,
    });
    bundle.app = { ...bundle.app, features: [...bundle.app.features, "analytics"] };
  }

  if (bundle.app.state.kind !== "ready") {
    return buildAnalyticsStatus(bundle, {
      code: "app_not_ready",
      title: "App provisioning in progress",
      message:
        "Analytics is queued and will automatically finish provisioning once your app finishes creating its Convex deployment.",
      action: "retry",
    });
  }

  const phConn = bundle.account?.posthog ?? null;
  if (!phConn) {
    const link = await startPostHogConnectLink(ctx, userId);
    return buildAnalyticsStatus(bundle, {
      code: "posthog_not_connected",
      title: "Connect PostHog",
      message:
        "Connect your PostHog account via OAuth so Disposabl can create or link a project and configure analytics automatically.",
      action: "connect_posthog",
      ...link,
      cliCommand: "disposabl analytics connect-posthog",
    });
  }

  let accessToken = await resolvePostHogToken(ctx, userId, phConn);
  if (!accessToken) {
    const link = await startPostHogConnectLink(ctx, userId);
    return buildAnalyticsStatus(bundle, {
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

  const runWithRefresh = async <T extends { ok: boolean; status?: number; errorCode?: string }>(
    fn: (tok: string) => Promise<T>,
  ): Promise<T> => {
    const first = await fn(accessToken!);
    if (!first.ok && (first.status === 401 || first.errorCode === "posthog_auth_revoked")) {
      const refreshed = await resolvePostHogToken(ctx, userId, phConn, true);
      if (refreshed) {
        accessToken = refreshed;
        return fn(refreshed);
      }
    }
    return first;
  };

  if (projectId !== undefined) {
    const fetched = await runWithRefresh((tok) =>
      getPostHogProject(phConn.apiHost, tok, projectId),
    );
    if (!fetched.ok) {
      if (fetched.status === 401) {
        const link = await startPostHogConnectLink(ctx, userId);
        return buildAnalyticsStatus(bundle, {
          code: "posthog_auth_revoked",
          title: "PostHog connection expired",
          message: "Your PostHog OAuth session expired. Reconnect PostHog and retry.",
          action: "connect_posthog",
          ...link,
        });
      }
      return buildAnalyticsStatus(bundle, {
        code: fetched.status === 403 ? "posthog_permission_denied" : "posthog_error",
        title: "Could not access PostHog project",
        message: fetched.message,
        action: "retry",
      });
    }
    targetProject = fetched.project;
    await configurePostHogProjectSettings(phConn.apiHost, accessToken, targetProject.id, bundle.appUrls);
  } else if (
    existingAppPh &&
    existingAppPh.organizationId === phConn.organizationId &&
    existingAppPh.region === phConn.region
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
      await configurePostHogProjectSettings(phConn.apiHost, accessToken, targetProject.id, bundle.appUrls);
    }
  }

  if (!targetProject) {
    const created = await runWithRefresh((tok) =>
      createPostHogProject(phConn.apiHost, tok, phConn.organizationId, bundle.app.name, bundle.appUrls),
    );
    if (!created.ok) {
      if (created.errorCode === "posthog_auth_revoked") {
        const link = await startPostHogConnectLink(ctx, userId);
        return buildAnalyticsStatus(bundle, {
          code: "posthog_auth_revoked",
          title: "PostHog connection expired",
          message: created.message,
          action: "connect_posthog",
          ...link,
          cliCommand: "disposabl analytics connect-posthog",
        });
      }
      if (created.errorCode === "posthog_project_limit") {
        const tierLabel =
          created.limitTier === "free"
            ? "PostHog Free plan limit (1 project)"
            : created.limitTier === "pay_as_you_go"
              ? "PostHog Pay-as-you-go limit (6 projects)"
              : "PostHog project limit reached";
        return buildAnalyticsStatus(bundle, {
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
        });
      }
      return buildAnalyticsStatus(bundle, {
        code: created.errorCode,
        title: "PostHog provisioning failed",
        message: created.message,
        action: "retry",
      });
    }
    targetProject = created.project;
  }

  // Resolve optional Personal API Key (used by @posthog/convex for local server-side flag evaluation).
  let resolvedPersonalKey: string | null | undefined = undefined;
  let sealedPersonalKey = existingAppPh?.personalApiKey;
  if (personalApiKey !== undefined) {
    const cleanPersonal = personalApiKey?.trim() || null;
    resolvedPersonalKey = cleanPersonal;
    sealedPersonalKey = cleanPersonal
      ? await sealSecret(userId, SCOPES.appPostHogPersonalKey(appId), cleanPersonal)
      : undefined;
  } else if (existingAppPh?.personalApiKey) {
    resolvedPersonalKey =
      (await unsealSecret(userId, SCOPES.appPostHogPersonalKey(appId), existingAppPh.personalApiKey)) ??
      undefined;
  }

  // Sync PostHog tokens to Convex deployment and GitHub Actions secrets.
  await pushPostHogSecretsToApp(ctx, userId, bundle, {
    projectToken: targetProject.apiToken,
    ingestHost: phConn.ingestHost,
    personalApiKey: resolvedPersonalKey,
  });

  // Automatically configure Convex Pro native PostHog Log Stream + PostHog Error Tracking integrations.
  let convexIntegrations: {
    status: "active" | "pro_plan_required" | "skipped" | "failed";
    logsIntegrationId?: string;
    errorsIntegrationId?: string;
    note?: string;
  } = { status: "skipped" };

  const cxAuth = await resolveConvexDeploymentAuthToken(userId, bundle);
  if (cxAuth) {
    convexIntegrations = await syncConvexPostHogIntegrations(
      cxAuth.token,
      cxAuth.deploymentName,
      {
        projectToken: targetProject.apiToken,
        host: phConn.ingestHost,
        serviceName: bundle.app.state.slug,
      },
    );
  }

  const sealedToken = await sealSecret(userId, SCOPES.appPostHogToken(appId), targetProject.apiToken);
  const savedPostHog: NonNullable<Doc<"appConnections">["posthog"]> = {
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

  await ctx.runMutation(internal.analytics.internal.savePostHogApp, {
    userId,
    appId,
    posthog: savedPostHog,
  });

  const refreshed: AnalyticsBundle | null = await ctx.runQuery(
    internal.analytics.internal.getBundle,
    { userId, appId },
  );
  return buildAnalyticsStatus(refreshed ?? bundle);
}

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
    }),
});

export const disable = platform.internalAction({
  platforms: true,
  description:
    "Disable PostHog analytics on an app: clears Convex/GitHub PostHog variables and removes managed Convex Pro PostHog integrations while keeping historical data intact in PostHog.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: analyticsStatusView,
  handler: async (ctx, { userId, appId }): Promise<AnalyticsStatusView> => {
    const bundle: AnalyticsBundle | null = await ctx.runQuery(
    internal.analytics.internal.getBundle,
    { userId, appId },
  );
    ensure(bundle, "App not found.", 404);

    await ctx.runMutation(internal.analytics.internal.setAnalyticsFeature, {
      userId,
      appId,
      enabled: false,
    });

    const phApp = bundle.appConn?.posthog ?? null;
    if (bundle.app.state.kind === "ready") {
      await pushPostHogSecretsToApp(ctx, userId, bundle, {
        projectToken: null,
        ingestHost: null,
        personalApiKey: null,
      }).catch((err) => {
        console.warn("[analytics] failed clearing remote PostHog secrets on disable:", err);
      });

      if (phApp?.convexLogsIntegrationId || phApp?.convexErrorsIntegrationId) {
        const cxAuth = await resolveConvexDeploymentAuthToken(userId, bundle);
        if (cxAuth) {
          await removeConvexPostHogIntegrations(cxAuth.token, cxAuth.deploymentName, {
            logsIntegrationId: phApp.convexLogsIntegrationId,
            errorsIntegrationId: phApp.convexErrorsIntegrationId,
          }).catch(() => {});
        }
      }
    }

    if (phApp) {
      await ctx.runMutation(internal.analytics.internal.savePostHogApp, {
        userId,
        appId,
        posthog: {
          projectId: phApp.projectId,
          projectName: phApp.projectName,
          organizationId: phApp.organizationId,
          region: phApp.region,
          apiHost: phApp.apiHost,
          ingestHost: phApp.ingestHost,
          projectToken: phApp.projectToken,
          ...(phApp.personalApiKey ? { personalApiKey: phApp.personalApiKey } : {}),
          convexIntegrationsStatus: "skipped",
          provisionedAt: phApp.provisionedAt,
        },
      });
    }

    const refreshed: AnalyticsBundle | null = await ctx.runQuery(
    internal.analytics.internal.getBundle,
    { userId, appId },
  );
    return buildAnalyticsStatus(
      refreshed ?? {
        ...bundle,
        app: {
          ...bundle.app,
          features: bundle.app.features.filter((f) => f !== "analytics"),
        },
      },
    );
  },
});

export const syncIntegrations = platform.internalAction({
  platforms: true,
  description:
    "Re-sync PostHog secrets and Convex Pro PostHog Logs & Error Tracking integrations for an app.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: analyticsStatusView,
  handler: async (ctx, { userId, appId }): Promise<AnalyticsStatusView> => {
    const bundle: AnalyticsBundle | null = await ctx.runQuery(
    internal.analytics.internal.getBundle,
    { userId, appId },
  );
    ensure(bundle, "App not found.", 404);
    ensure(
      bundle.app.features.includes("analytics"),
      "Enable analytics on this app before syncing integrations.",
      400,
    );
    return provisionAnalyticsForApp(ctx, {
      userId,
      appId,
      ensureFeature: false,
    });
  },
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
    ensure(phConn, 'PostHog is not connected. Call connections/startFlow with provider="posthog" first.', 400);

    let token = await resolvePostHogToken(ctx, userId, phConn);
    ensure(token, "PostHog authorization expired. Reconnect PostHog.", 401);

    let listed = await listPostHogProjects(phConn.apiHost, token, phConn.organizationId);
    if (!listed.ok && listed.status === 401) {
      const refreshed = await resolvePostHogToken(ctx, userId, phConn, true);
      if (refreshed) {
        token = refreshed;
        listed = await listPostHogProjects(phConn.apiHost, token, phConn.organizationId);
      }
    }
    if (!listed.ok) {
      throw new ConvexError(listed.message);
    }
    return {
      organizationName: phConn.organizationName,
      region: phConn.region,
      projects: listed.projects
        .filter((p) => !p.isDemo)
        .map((p) => ({ id: p.id, name: p.name })),
    };
  },
});

export const configureGeneratedApp = internalAction({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { userId, appId }) => {
    try {
      await provisionAnalyticsForApp(ctx, { userId, appId, ensureFeature: false });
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
    const appIds = await ctx.runQuery(internal.analytics.internal.listPendingApps, { userId });
    for (const appId of appIds) {
      try {
        await provisionAnalyticsForApp(ctx, { userId, appId, ensureFeature: false });
      } catch (err) {
        console.warn(`[analytics] resumePendingApps failed for app ${appId}:`, err);
      }
    }
    return null;
  },
});
