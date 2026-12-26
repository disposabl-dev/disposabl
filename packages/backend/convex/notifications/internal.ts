import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../_generated/server";
import { internalMutation, internalQuery, platform } from "../functions";
import { readAccount } from "../lib/account";
import { ensure } from "../lib/core";
import { appGithub, readGithubDisposablManifest } from "../lib/github";
import {
  evaluateNotificationRequirements,
  normalizeManifestPlatforms,
  notificationStatusView,
  parseDisposablManifestPlatforms,
  type AppPlatform,
  type NotificationManifestSource,
  type NotificationStatusView,
} from "../lib/notifications";
import schema from "../schema";
import { platform as platformValidator } from "../states";

async function getOwnedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">): Promise<Doc<"apps"> | null> {
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

function buildStatusView(input: {
  appId: Id<"apps">;
  enabled: boolean;
  platforms: AppPlatform[];
  manifestSource: NotificationManifestSource;
  account: Doc<"connections"> | null;
  googleCloudConnectUrl?: string;
  googleCloudConnectUrlError?: string;
}): NotificationStatusView {
  const { checks, errors } = evaluateNotificationRequirements({
    platforms: input.platforms,
    account: input.account,
    googleCloudConnectUrl: input.googleCloudConnectUrl,
    googleCloudConnectUrlError: input.googleCloudConnectUrlError,
  });
  return {
    appId: input.appId,
    status: input.enabled ? "enabled" : "disabled",
    enabled: input.enabled,
    platforms: input.platforms,
    manifestSource: input.manifestSource,
    checks,
    errors,
  };
}

export const getContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
    }),
    v.null(),
  ),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    return { app, account: await readAccount(ctx, userId) };
  },
});

export const setEnabled = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    enabled: v.boolean(),
    platforms: v.optional(v.array(platformValidator)),
  },
  returns: v.object({ enabled: v.boolean(), platforms: v.array(platformValidator) }),
  handler: async (ctx, { userId, appId, enabled, platforms }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    ensure(app.state.kind !== "deleting", "Cannot update notifications while an app is being deleted.", 409);

    const featureSet = new Set(app.features);
    if (enabled) featureSet.add("notifications");
    else featureSet.delete("notifications");
    const nextFeatures = [...featureSet];

    const patch: Partial<Pick<Doc<"apps">, "features" | "platforms">> = {};
    if (nextFeatures.length !== app.features.length || nextFeatures.some((f, i) => app.features[i] !== f)) {
      patch.features = nextFeatures;
    }
    const nextPlatforms = platforms ? [...new Set(["web" as const, ...platforms])] : app.platforms;
    if (
      platforms &&
      (nextPlatforms.length !== app.platforms.length || nextPlatforms.some((p, i) => app.platforms[i] !== p))
    ) {
      patch.platforms = nextPlatforms;
    }
    if (Object.keys(patch).length > 0) await ctx.db.patch("apps", appId, patch);
    return { enabled, platforms: nextPlatforms };
  },
});

async function resolveAuthoritativePlatforms(
  app: Doc<"apps">,
  account: Doc<"connections"> | null,
  manifestPlatforms?: AppPlatform[],
): Promise<{ platforms: AppPlatform[]; manifestSource: NotificationManifestSource }> {
  const local = normalizeManifestPlatforms(manifestPlatforms);
  if (local) return { platforms: local, manifestSource: "local_manifest" };

  const gh = appGithub(app);
  const installationId =
    (gh && account?.github?.owner.toLowerCase() === gh.owner.toLowerCase()
      ? account.github.installationId
      : undefined) || gh?.installationId;
  if (gh && installationId) {
    const manifest = await readGithubDisposablManifest(installationId, gh.owner, gh.repoName);
    const parsed = manifest ? parseDisposablManifestPlatforms(manifest.raw) : null;
    if (parsed) return { platforms: parsed, manifestSource: "github_manifest" };
  }

  return { platforms: app.platforms, manifestSource: "app_record" };
}

async function mintGoogleCloudConnectUrl(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<{ url?: string; error?: string }> {
  try {
    const flow = await ctx.runAction(internal.connections.internal.startFlow, {
      userId,
      provider: "googleCloud",
    });
    return { url: flow.url };
  } catch (err) {
    const message =
      err instanceof ConvexError && typeof err.data === "string"
        ? err.data
        : "Google Cloud OAuth connection link could not be generated.";
    return { error: message };
  }
}

export const status = platform.internalQuery({
  platforms: true,
  description:
    "View whether push notifications are enabled or disabled for an app, along with platform requirements (Google Cloud OAuth for Android, APNs for iOS).",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(notificationStatusView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const account = await readAccount(ctx, userId);
    return buildStatusView({
      appId,
      enabled: app.features.includes("notifications"),
      platforms: app.platforms,
      manifestSource: "app_record",
      account,
    });
  },
});

export const enable = platform.internalAction({
  platforms: true,
  description:
    "Enable push notifications for an app after checking disposabl.json platforms. Enables immediately for web-only apps; returns actionable errors (with a Google Cloud OAuth connection link for Android and secure APNs setup instructions for iOS) when required credentials are missing.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    manifestPlatforms: v.optional(v.array(platformValidator)),
  },
  returns: notificationStatusView,
  handler: async (ctx, { userId, appId, manifestPlatforms }): Promise<NotificationStatusView> => {
    const data = await ctx.runQuery(internal.notifications.internal.getContext, { userId, appId });
    ensure(data, "App not found.", 404);
    ensure(
      data.app.state.kind !== "deleting",
      "Cannot enable notifications while an app is being deleted.",
      409,
    );

    const { platforms, manifestSource } = await resolveAuthoritativePlatforms(
      data.app,
      data.account,
      manifestPlatforms,
    );

    const needsAndroidFlow = platforms.includes("android") && !data.account?.googleCloud;
    const flow = needsAndroidFlow ? await mintGoogleCloudConnectUrl(ctx, userId) : {};

    const evaluated = buildStatusView({
      appId,
      enabled: false,
      platforms,
      manifestSource,
      account: data.account,
      googleCloudConnectUrl: flow.url,
      googleCloudConnectUrlError: flow.error,
    });

    if (evaluated.errors.length > 0) {
      return evaluated;
    }

    await ctx.runMutation(internal.notifications.internal.setEnabled, {
      userId,
      appId,
      enabled: true,
      platforms,
    });

    return {
      ...evaluated,
      status: "enabled",
      enabled: true,
    };
  },
});

export const disable = platform.internalMutation({
  platforms: true,
  description: "Disable push notifications for an app.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: notificationStatusView,
  handler: async (ctx, { userId, appId }): Promise<NotificationStatusView> => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    ensure(app.state.kind !== "deleting", "Cannot update notifications while an app is being deleted.", 409);

    const featureSet = new Set(app.features);
    featureSet.delete("notifications");
    const nextFeatures = [...featureSet];
    if (nextFeatures.length !== app.features.length) {
      await ctx.db.patch("apps", appId, { features: nextFeatures });
    }
    const account = await readAccount(ctx, userId);
    return buildStatusView({
      appId,
      enabled: false,
      platforms: app.platforms,
      manifestSource: "app_record",
      account,
    });
  },
});
