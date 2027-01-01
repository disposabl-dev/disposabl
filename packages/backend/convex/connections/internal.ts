import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx, type QueryCtx } from "../_generated/server";
import {
  getOwnedApp,
  loadAppBundle,
  readAppConn,
  readAppSecrets,
  readLinkedStores,
} from "../apps/access";
import { internalMutation, internalQuery, platform } from "../functions";
import { readAccount } from "../lib/account";
import {
  apnsEnvironment,
  collectAppleSecrets,
  collectAppleStoreGithubSecrets,
  mergeAccountAppleAuth,
  mergeApns,
  mergeAppAppleAuth,
  mergeAppleStore,
  resolveAppleAuth,
  sealAccountAppleAuth,
  sealApns,
  sealAppAppleAuth,
  sealAppleStore,
} from "../lib/apple";
import { cloudflareConnectionKey, cloudflareFlowUrl } from "../lib/cloudflare";
import { appConvex, convexConnectionKey, convexFlowUrl, syncConvexEnvVars } from "../lib/convex";
import {
  appOrigin,
  convexErrorMessage,
  convexSiteOrigin,
  ensure,
  hashState,
  HttpError,
  sealSecret,
} from "../lib/core";
import { defined, SCOPES, secretName, unsealOrThrow } from "../lib/crypto";
import { primaryVerifiedDomain } from "../lib/domains";
import {
  appGithub,
  githubConnectionKey,
  githubFlowUrls,
  resolveGithubInstallationId,
  syncGithubSecrets,
  type SecretChange,
} from "../lib/github";
import {
  collectGoogleSecrets,
  collectPlayStoreGithubSecrets,
  resolveGoogleAuth,
  sealAndroidKeystore,
  sealGoogleAuth,
  sealPlayAccount,
} from "../lib/google";
import { googleCloudConnectionKey, googleCloudFlowUrl } from "../lib/googleCloud";
import {
  createPkcePair,
  posthogConnectionKey,
  posthogFlowUrl,
  posthogProjectDashboardUrl,
} from "../lib/posthog";
import { connectionFlowMachine } from "../machines";
import schema, {
  androidKeystore,
  androidPushConnection,
  appleIosCert,
  appleMacosCert,
  applePushConnection,
  appleStoreAppConnection,
  cloudflareConnection,
  convexConnection,
  githubConnection,
  googleAuthConnection,
  googleCloudConnection,
  playConnection,
  playStoreAppConnection,
  posthogAppConnection,
  posthogConnection,
  secretTarget,
} from "../schema";
import {
  oauthProvider,
  platform as platformValidator,
  posthogIntegrationsStatus,
  posthogRegion,
} from "../states";

export const EXPIRED_MSG = "Invalid or expired connection link. Request a new link from Disposabl.";
const ACCOUNT_SLOTS = [
  "github",
  "convex",
  "cloudflare",
  "googleCloud",
  "posthog",
  "googleAuth",
  "play",
  "appleAuth",
  "apple",
  "apns",
] as const;
const APP_SLOTS = [
  "appleAuth",
  "appleAuthDisabled",
  "googleAuth",
  "googleAuthDisabled",
  "androidKeystore",
  "androidPush",
  "applePush",
  "appleStore",
  "playStore",
  "posthog",
  "posthogPending",
  "posthogError",
  "posthogCreatingLease",
  "posthogProvisioning",
  "posthogRemoteDirtyCount",
  "posthogUncertainStreams",
  "notificationPlatforms",
] as const;

type FlowCtx = JobCtx<DataModel> & InternalCtx;
type OAuthProvider = Infer<typeof oauthProvider>;
type AppContext = {
  app: Doc<"apps">;
  account: Doc<"connections"> | null;
  appConn: Doc<"appConnections"> | null;
  secrets: Doc<"appSecrets">[];
  linkedStores: { apple: boolean; play: boolean };
};

export const disconnectSlot = v.union(
  v.literal("github"),
  v.literal("convex"),
  v.literal("cloudflare"),
  v.literal("googleCloud"),
  v.literal("posthog"),
  v.literal("appleAuth"),
  v.literal("googleAuth"),
  v.literal("apple"),
  v.literal("appleIosCert"),
  v.literal("appleMacosCert"),
  v.literal("apns"),
  v.literal("apnsProduction"),
  v.literal("apnsSandbox"),
  v.literal("play"),
);
export const certArg = v.object({ p12: v.string(), password: v.string() });
export const googleAuthArg = v.object({
  clientId: v.optional(v.string()),
  clientSecret: v.optional(v.string()),
  clientSecretJson: v.optional(v.string()),
});
export const accountAppleAuthArg = v.object({
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
});
export const appAppleAuthArg = v.object({
  servicesId: v.optional(v.string()),
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
});
export const appleStoreArg = v.object({
  issuerId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  apiKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
  iosCert: v.optional(certArg),
  macosCert: v.optional(certArg),
});
export const apnsKeyArg = v.object({
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
});
export const apnsArg = v.object({
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
  environment: v.optional(apnsEnvironment),
  production: v.optional(apnsKeyArg),
  sandbox: v.optional(apnsKeyArg),
});
export const keystoreArg = v.object({
  alias: v.string(),
  base64: v.string(),
  password: v.string(),
});

export const accountView = v.object({
  github: v.union(v.object({ owner: v.string(), login: v.string() }), v.null()),
  convex: v.union(v.object({ teamId: v.number(), teamSlug: v.string() }), v.null()),
  cloudflare: v.union(v.object({ accountId: v.string(), accountName: v.string() }), v.null()),
  googleCloud: v.union(
    v.object({ email: v.string(), scopes: v.array(v.string()), connectedAt: v.number() }),
    v.null(),
  ),
  posthog: v.union(
    v.object({
      region: posthogRegion,
      apiHost: v.string(),
      ingestHost: v.string(),
      organizationId: v.string(),
      organizationName: v.string(),
      email: v.optional(v.string()),
      connectedAt: v.number(),
    }),
    v.null(),
  ),
  appleAuth: v.union(v.object({ teamId: v.string(), keyId: v.string() }), v.null()),
  googleAuth: v.union(v.object({ clientId: v.string() }), v.null()),
  apple: v.union(
    v.object({
      issuerId: v.string(),
      keyId: v.string(),
      iosCert: v.optional(v.object({ sha1: v.string(), expiresAt: v.number() })),
      macosCert: v.optional(v.object({ identity: v.string(), expiresAt: v.number() })),
    }),
    v.null(),
  ),
  apns: v.union(
    v.object({
      teamId: v.string(),
      production: v.optional(v.object({ keyId: v.string() })),
      sandbox: v.optional(v.object({ keyId: v.string() })),
    }),
    v.null(),
  ),
  play: v.union(v.object({ clientEmail: v.string() }), v.null()),
});
export const androidPushView = v.object({
  projectId: v.string(),
  projectNumber: v.string(),
  androidAppId: v.string(),
  packageName: v.string(),
  hasGoogleServicesJson: v.boolean(),
});
export const presentAndroidPush = (
  c: Doc<"appConnections">["androidPush"],
): Infer<typeof androidPushView> | null =>
  c
    ? {
        projectId: c.projectId,
        projectNumber: c.projectNumber,
        androidAppId: c.androidAppId,
        packageName: c.packageName,
        hasGoogleServicesJson: Boolean(c.googleServicesJson),
      }
    : null;
export const appleStoreLinkView = v.object({
  bundleId: v.string(),
  externalId: v.optional(v.string()),
  webhookActive: v.boolean(),
  webhookWarning: v.optional(v.string()),
  emailToken: v.optional(v.string()),
});
export const playStoreLinkView = v.object({
  packageName: v.string(),
  managedPublishingDetected: v.optional(v.boolean()),
  emailToken: v.optional(v.string()),
});
export const presentAppleStoreLink = (
  c: Doc<"appConnections">["appleStore"],
): Infer<typeof appleStoreLinkView> | null =>
  c
    ? {
        bundleId: c.bundleId,
        ...(c.externalId ? { externalId: c.externalId } : {}),
        webhookActive: Boolean(c.webhookId),
        ...(c.webhookWarning ? { webhookWarning: c.webhookWarning } : {}),
        ...(c.emailToken ? { emailToken: c.emailToken } : {}),
      }
    : null;
export const presentPlayStoreLink = (
  c: Doc<"appConnections">["playStore"],
): Infer<typeof playStoreLinkView> | null =>
  c
    ? {
        packageName: c.packageName,
        ...(c.managedPublishingDetected !== undefined
          ? { managedPublishingDetected: c.managedPublishingDetected }
          : {}),
        ...(c.emailToken ? { emailToken: c.emailToken } : {}),
      }
    : null;
export const posthogAppView = v.object({
  projectId: v.number(),
  projectName: v.string(),
  organizationId: v.string(),
  region: posthogRegion,
  apiHost: v.string(),
  ingestHost: v.string(),
  dashboardUrl: v.string(),
  hasPersonalApiKey: v.boolean(),
  convexIntegrationsStatus: v.optional(posthogIntegrationsStatus),
  convexIntegrationsNote: v.optional(v.string()),
  provisionedAt: v.number(),
});
export const presentPostHogApp = (
  c: Doc<"appConnections">["posthog"],
): Infer<typeof posthogAppView> | null =>
  c
    ? {
        projectId: c.projectId,
        projectName: c.projectName,
        organizationId: c.organizationId,
        region: c.region,
        apiHost: c.apiHost,
        ingestHost: c.ingestHost,
        dashboardUrl: posthogProjectDashboardUrl(c.apiHost, c.projectId),
        hasPersonalApiKey: Boolean(c.personalApiKey),
        ...(c.convexIntegrationsStatus ? { convexIntegrationsStatus: c.convexIntegrationsStatus } : {}),
        ...(c.convexIntegrationsNote ? { convexIntegrationsNote: c.convexIntegrationsNote } : {}),
        provisionedAt: c.provisionedAt,
      }
    : null;
export const appView = v.object({
  appId: v.id("apps"),
  callbacks: v.object({
    appleDomain: v.string(),
    appleReturnUrl: v.string(),
    googleRedirectUri: v.string(),
  }),
  appleAuth: v.object({
    ready: v.boolean(),
    source: v.union(v.literal("app"), v.literal("account"), v.null()),
    servicesId: v.optional(v.string()),
  }),
  googleAuth: v.object({
    ready: v.boolean(),
    source: v.union(v.literal("app"), v.literal("account"), v.null()),
    clientId: v.optional(v.string()),
  }),
  apple: v.object({
    ready: v.boolean(),
    testflightReady: v.boolean(),
    notarizationReady: v.boolean(),
  }),
  play: v.object({ ready: v.boolean(), keystoreAlias: v.optional(v.string()) }),
  androidPush: v.optional(v.union(androidPushView, v.null())),
  applePush: v.optional(v.union(applePushConnection, v.null())),
  appleStore: v.optional(v.union(appleStoreLinkView, v.null())),
  playStore: v.optional(v.union(playStoreLinkView, v.null())),
  posthog: v.optional(v.union(posthogAppView, v.null())),
  secrets: v.array(v.object({ _id: v.id("appSecrets"), name: v.string(), target: secretTarget })),
});
export const syncView = v.object({
  githubSynced: v.array(v.string()),
  convexSynced: v.array(v.string()),
  derivedSynced: v.array(v.string()),
  customSynced: v.array(v.string()),
});

const applePatchArg = v.object({
  issuerId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  apiKey: v.optional(v.string()),
  iosCert: v.optional(appleIosCert),
  macosCert: v.optional(appleMacosCert),
});
const apnsKeyPatchArg = v.object({
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
});
const apnsPatchArg = v.object({
  teamId: v.optional(v.string()),
  production: v.optional(apnsKeyPatchArg),
  sandbox: v.optional(apnsKeyPatchArg),
});
const appleAuthPatchArg = v.object({
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
});
const appAppleAuthPatchArg = v.object({
  servicesId: v.optional(v.string()),
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
});
const oauthTokenPatchFields = {
  userId: v.id("users"),
  expectedAccessToken: v.string(),
  accessToken: v.string(),
  refreshToken: v.optional(v.string()),
  expiresAt: v.optional(v.number()),
};

const nullable = async <T, R>(val: T | null | undefined, fn: (v: T) => R | Promise<R>) =>
  val === undefined ? undefined : val === null ? null : fn(val);
const slotPatch = <K extends string>(updates: Partial<Record<K, unknown>>, keys: readonly K[]) =>
  Object.fromEntries(
    keys.flatMap((k) =>
      updates[k] === undefined ? [] : [[k, updates[k] === null ? undefined : updates[k]]],
    ),
  );
const providerConnKey = (a: Doc<"connections"> | null, p: OAuthProvider) =>
  p === "github"
    ? githubConnectionKey(a?.github)
    : p === "convex"
      ? convexConnectionKey(a?.convex)
      : p === "cloudflare"
        ? cloudflareConnectionKey(a?.cloudflare)
        : p === "googleCloud"
          ? googleCloudConnectionKey(a?.googleCloud)
          : posthogConnectionKey(a?.posthog);
const requireAppCtx = async (
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
): Promise<AppContext> => {
  const appCtx: AppContext | null = await ctx.runQuery(
    internal.connections.internal.getAppContext,
    { userId, appId },
  );
  ensure(appCtx, "App not found.", 404);
  return appCtx;
};

export function presentAccount(s: Doc<"connections"> | null): Infer<typeof accountView> {
  const {
    github,
    convex,
    cloudflare,
    googleCloud,
    posthog,
    appleAuth,
    googleAuth,
    apple,
    apns,
    play,
  } = s ?? {};
  return {
    github: github ? { owner: github.owner, login: github.member.login } : null,
    convex: convex ? { teamId: convex.teamId, teamSlug: convex.teamSlug } : null,
    cloudflare: cloudflare
      ? { accountId: cloudflare.accountId, accountName: cloudflare.accountName }
      : null,
    googleCloud: googleCloud
      ? {
          email: googleCloud.email,
          scopes: googleCloud.scopes,
          connectedAt: googleCloud.connectedAt,
        }
      : null,
    posthog: posthog
      ? {
          region: posthog.region,
          apiHost: posthog.apiHost,
          ingestHost: posthog.ingestHost,
          organizationId: posthog.organizationId,
          organizationName: posthog.organizationName,
          ...(posthog.email ? { email: posthog.email } : {}),
          connectedAt: posthog.connectedAt,
        }
      : null,
    appleAuth: appleAuth ? { teamId: appleAuth.teamId, keyId: appleAuth.keyId } : null,
    googleAuth: googleAuth ? { clientId: googleAuth.clientId } : null,
    apple: apple
      ? {
          issuerId: apple.issuerId,
          keyId: apple.keyId,
          ...defined({
            iosCert: apple.iosCert && {
              sha1: apple.iosCert.sha1,
              expiresAt: apple.iosCert.expiresAt,
            },
            macosCert: apple.macosCert && {
              identity: apple.macosCert.identity,
              expiresAt: apple.macosCert.expiresAt,
            },
          }),
        }
      : null,
    apns: apns
      ? {
          teamId: apns.teamId,
          ...defined({
            production: apns.production && { keyId: apns.production.keyId },
            sandbox: apns.sandbox && { keyId: apns.sandbox.keyId },
          }),
        }
      : null,
    play: play ? { clientEmail: play.clientEmail } : null,
  };
}

async function supersedeFlows(ctx: FlowCtx, userId: Id<"users">, provider: OAuthProvider) {
  const rows = (
    await Promise.all(
      (["pending", "claimed"] as const).map((kind) =>
        ctx.db
          .query("connectionFlows")
          .withIndex("by_userId_and_provider_and_state", (q) =>
            q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind),
          )
          .collect(),
      ),
    )
  ).flat();
  for (const flow of rows)
    await connectionFlowMachine.trySend(ctx, flow._id, { type: "SUPERSEDE" });
}

async function findPendingFlow(ctx: QueryCtx, stateHash: string, provider: OAuthProvider) {
  const flow = await ctx.db
    .query("connectionFlows")
    .withIndex("by_stateHash", (q) => q.eq("state.stateHash", stateHash))
    .unique();
  return flow && flow.provider === provider && flow.state.kind === "pending" ? flow : null;
}

async function patchOAuthTokens(
  ctx: Pick<FlowCtx, "db">,
  field: "cloudflare" | "googleCloud" | "posthog",
  matchKey: "accountId" | "subject" | "organizationId",
  expectedId: string,
  args: {
    userId: Id<"users">;
    expectedAccessToken: string;
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
  },
) {
  const saved = await readAccount(ctx, args.userId),
    curr = saved?.[field];
  if (
    !saved ||
    !curr ||
    (curr as Record<string, unknown>)[matchKey] !== expectedId ||
    curr.accessToken !== args.expectedAccessToken
  )
    return false;
  await ctx.db.patch("connections", saved._id, {
    [field]: {
      ...curr,
      accessToken: args.accessToken,
      ...defined({ refreshToken: args.refreshToken, expiresAt: args.expiresAt }),
    },
  });
  return true;
}

function safeSyncError(target: "GitHub" | "Convex", err: unknown): string {
  const msg = convexErrorMessage(err);
  if (msg !== null) return `${target} sync failed: ${msg}`;
  console.error(`[connections] ${target} sync failed:`, err);
  return `${target} sync failed. Please try again.`;
}

async function pushIndependent(
  ctx: ActionCtx,
  userId: Id<"users">,
  appCtx: AppContext,
  ghChanges: SecretChange[],
  cxChanges: SecretChange[],
  onGithubSettled?: (succeeded: ReadonlySet<string>) => Promise<void>,
) {
  const [ghRes, cxRes] = await Promise.allSettled([
    syncGithubSecrets(
      ctx,
      appCtx.app,
      appCtx.account,
      ghChanges,
      onGithubSettled ? { onSettled: onGithubSettled } : undefined,
    ),
    syncConvexEnvVars(userId, appCtx.app, appCtx.account, appCtx.secrets, cxChanges),
  ]);
  const errors = [
    ...(ghRes.status === "rejected" ? [safeSyncError("GitHub", ghRes.reason)] : []),
    ...(cxRes.status === "rejected" ? [safeSyncError("Convex", cxRes.reason)] : []),
  ];
  if (errors.length) {
    const ok = [
      ...(ghRes.status === "fulfilled" && ghRes.value.length
        ? [`GitHub (${ghRes.value.length})`]
        : []),
      ...(cxRes.status === "fulfilled" && cxRes.value.length
        ? [`Convex (${cxRes.value.length})`]
        : []),
    ];
    const message = ok.length
      ? `${errors.join(" ")} (Succeeded: ${ok.join(", ")}.)`
      : errors.join(" ");
    if (
      (ghRes.status === "rejected" && ghRes.reason instanceof HttpError) ||
      (cxRes.status === "rejected" && cxRes.reason instanceof HttpError)
    )
      throw new HttpError(message, 502);
    throw new ConvexError(message);
  }
  return {
    githubSynced: ghRes.status === "fulfilled" ? ghRes.value : [],
    convexSynced: cxRes.status === "fulfilled" ? cxRes.value : [],
  };
}

export async function runAppSync(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  opts?: { includeIap?: boolean; clearUnconfiguredAuth?: boolean; clearRemovedKeystore?: boolean },
): Promise<Infer<typeof syncView>> {
  const appCtx = await requireAppCtx(ctx, userId, appId),
    { app, account, appConn, secrets, linkedStores } = appCtx;
  const iap = Boolean(opts?.includeIap) || app.features.includes("payments"),
    clearUnconfiguredAuth = Boolean(opts?.clearUnconfiguredAuth);
  const [appleSecrets, googleSecrets, unsealedCustom] = await Promise.all([
    collectAppleSecrets(userId, app, account, appConn, {
      iap,
      clearUnconfiguredAuth,
      appleStoreLinked: linkedStores.apple,
    }),
    collectGoogleSecrets(userId, app, account, appConn, {
      iap,
      clearUnconfiguredAuth,
      clearRemovedKeystore: Boolean(opts?.clearRemovedKeystore),
      playStoreLinked: linkedStores.play,
    }),
    Promise.all(
      secrets.map(async (row) => ({
        row,
        plain: await unsealOrThrow(
          userId,
          SCOPES.appSecret(appId, row.name),
          row.value,
          `custom app secret ${row.name}`,
        ),
      })),
    ),
  ]);
  const gh = new Map<string, string | null>(),
    cx = new Map<string, string | null>(),
    derived = new Set<string>(),
    custom = new Set<string>();
  for (const [k, val] of [...appleSecrets.gh, ...googleSecrets.gh]) {
    gh.set(k, val);
    derived.add(k);
  }
  for (const [k, val] of [...appleSecrets.cx, ...googleSecrets.cx]) {
    cx.set(k, val);
    derived.add(k);
  }
  const pushedAnalytics = Boolean(app.features.includes("analytics") && appConn?.posthog?.active);
  const analyticsSeqBefore = app.analyticsConfigSeq ?? 0;
  if (pushedAnalytics && appConn?.posthog) {
    const phToken = await unsealOrThrow(
      userId,
      SCOPES.appPostHogToken(appId),
      appConn.posthog.projectToken,
      "PostHog project token",
    );
    const phPersonal = appConn.posthog.personalApiKey
      ? await unsealOrThrow(
          userId,
          SCOPES.appPostHogPersonalKey(appId),
          appConn.posthog.personalApiKey,
          "PostHog personal API key",
        )
      : null;
    for (const [k, val] of [
      ["ONE_PUBLIC_POSTHOG_KEY", phToken],
      ["ONE_PUBLIC_POSTHOG_HOST", appConn.posthog.ingestHost],
    ] as const) {
      gh.set(k, val);
      derived.add(k);
    }
    for (const [k, val] of [
      ["POSTHOG_PROJECT_TOKEN", phToken],
      ["POSTHOG_HOST", appConn.posthog.ingestHost],
      ...(phPersonal ? ([["POSTHOG_PERSONAL_API_KEY", phPersonal]] as const) : []),
    ] as const) {
      cx.set(k, val);
      derived.add(k);
    }
  }
  for (const { row, plain } of unsealedCustom) {
    if (row.target !== "convex") gh.set(row.name, plain);
    if (row.target !== "github") cx.set(row.name, plain);
    custom.add(row.name);
    derived.delete(row.name);
  }
  const customGithubAppleAppId = unsealedCustom.some(
    ({ row }) => row.name === "APPLE_APP_ID" && row.target !== "convex",
  );
  const derivedAppleAppIdVal = customGithubAppleAppId ? undefined : gh.get("APPLE_APP_ID");
  let githubSynced: string[];
  let convexSynced: string[];
  try {
    const pushed = await pushIndependent(
      ctx,
      userId,
      appCtx,
      Array.from(gh, ([name, value]) => ({ name, value })),
      Array.from(cx, ([name, value]) => ({ name, value })),
      derivedAppleAppIdVal !== undefined ||
        (customGithubAppleAppId && appConn?.appleStore?.appleAppIdSynced)
        ? async (succeeded) => {
            if (!succeeded.has("APPLE_APP_ID")) return;
            if (typeof derivedAppleAppIdVal === "string") {
              await ctx.runMutation(internal.connections.internal.setAppleAppIdSynced, {
                appId,
                synced: true,
              });
            } else if (derivedAppleAppIdVal === null) {
              await ctx.runMutation(internal.connections.internal.setAppleAppIdSynced, {
                appId,
                synced: false,
                requireNotManaging: true,
              });
            } else if (customGithubAppleAppId && appConn?.appleStore?.appleAppIdSynced) {
              await ctx.runMutation(internal.connections.internal.setAppleAppIdSynced, {
                appId,
                synced: false,
              });
            }
          }
        : undefined,
    );
    githubSynced = pushed.githubSynced;
    convexSynced = pushed.convexSynced;
  } finally {
    if (pushedAnalytics) {
      await ctx
        .runAction(internal.analytics.internal.reconcileAfterAppSync, {
          userId,
          appId,
          expectedConfigSeq: analyticsSeqBefore,
          ...(appConn?.posthog?.projectId !== undefined
            ? { pushedProjectId: appConn.posthog.projectId }
            : {}),
        })
        .catch(() => {});
    }
  }
  const synced = new Set([...githubSynced, ...convexSynced]);
  return {
    githubSynced,
    convexSynced,
    derivedSynced: [...derived].filter((n) => synced.has(n)).sort(),
    customSynced: [...custom].filter((n) => synced.has(n)).sort(),
  };
}

export const syncStoreGithubSecrets = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: v.union(v.literal("apple"), v.literal("play")),
    clearUnlinkedAppleAppId: v.optional(v.boolean()),
  },
  returns: v.object({
    synced: v.array(v.string()),
    skippedReason: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    { userId, appId, store, clearUnlinkedAppleAppId },
  ): Promise<{ synced: string[]; skippedReason?: string }> => {
    const appCtx = await requireAppCtx(ctx, userId, appId),
      { app, account, appConn, secrets, linkedStores } = appCtx;
    if (clearUnlinkedAppleAppId && linkedStores[store]) {
      return { synced: [], skippedReason: "store_relinked" };
    }
    if (!linkedStores[store] && !(store === "apple" && clearUnlinkedAppleAppId)) {
      return { synced: [], skippedReason: "store_not_linked" };
    }
    if (app.state.kind !== "ready") return { synced: [], skippedReason: "app_not_ready" };
    const ghInfo = appGithub(app);
    if (!ghInfo || !resolveGithubInstallationId(ghInfo, account)) {
      return { synced: [], skippedReason: "github_not_connected" };
    }
    const customGithubNames = new Set(
      secrets.filter((row) => row.target !== "convex").map((row) => row.name),
    );
    if (!linkedStores[store]) {
      if (!appConn?.appleStore?.appleAppIdSynced) return { synced: [] };
      const synced = customGithubNames.has("APPLE_APP_ID")
        ? []
        : await syncGithubSecrets(ctx, app, account, [{ name: "APPLE_APP_ID", value: null }]);
      await ctx.runMutation(internal.connections.internal.setAppleAppIdSynced, {
        appId,
        synced: false,
        requireNotManaging: !customGithubNames.has("APPLE_APP_ID"),
      });
      return { synced };
    }
    const derived =
      store === "apple"
        ? await collectAppleStoreGithubSecrets(userId, app, account, appConn)
        : await collectPlayStoreGithubSecrets(userId, app, account, appConn);
    const changes: SecretChange[] = derived
      .filter(([name]) => !customGithubNames.has(name))
      .map(([name, value]) => ({ name, value }));
    if (!changes.length) return { synced: [] };
    const hasDerivedAppleAppId =
      store === "apple" && changes.some((c) => c.name === "APPLE_APP_ID" && c.value !== null);
    const synced = await syncGithubSecrets(
      ctx,
      app,
      account,
      changes,
      hasDerivedAppleAppId
        ? {
            onSettled: async (succeeded) => {
              if (succeeded.has("APPLE_APP_ID")) {
                await ctx.runMutation(internal.connections.internal.setAppleAppIdSynced, {
                  appId,
                  synced: true,
                });
              }
            },
          }
        : undefined,
    );
    return { synced };
  },
});

export const setAppleAppIdSynced = internalMutation({
  args: {
    appId: v.id("apps"),
    synced: v.boolean(),
    requireNotManaging: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, { appId, synced, requireNotManaging }) => {
    const existing = await readAppConn(ctx, appId);
    if (!existing?.appleStore) return null;
    if (synced) {
      if (existing.appleStore.appleAppIdSynced) return null;
      await ctx.db.patch("appConnections", existing._id, {
        appleStore: { ...existing.appleStore, appleAppIdSynced: true },
      });
      return null;
    }
    if (!existing.appleStore.appleAppIdSynced) return null;
    if (requireNotManaging) {
      const [app, linked] = await Promise.all([
        ctx.db.get("apps", appId),
        readLinkedStores(ctx, appId, existing),
      ]);
      if (app && app.platforms.includes("ios") && linked.apple) return null;
    }
    const nextAppleStore = { ...existing.appleStore };
    delete nextAppleStore.appleAppIdSynced;
    await ctx.db.patch("appConnections", existing._id, { appleStore: nextAppleStore });
    return null;
  },
});

export const getAccountRow = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(schema.doc("connections"), v.null()),
  handler: (ctx, { userId }) => readAccount(ctx, userId),
});

export const getAppContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      appConn: v.union(schema.doc("appConnections"), v.null()),
      secrets: v.array(schema.doc("appSecrets")),
      linkedStores: v.object({ apple: v.boolean(), play: v.boolean() }),
    }),
    v.null(),
  ),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const bundle = await loadAppBundle(ctx, app);
    const linkedStores = await readLinkedStores(ctx, app._id, bundle.appConn);
    return { app, ...bundle, linkedStores };
  },
});

export const patchAccount = internalMutation({
  args: {
    userId: v.id("users"),
    github: v.optional(v.union(githubConnection, v.null())),
    convex: v.optional(v.union(convexConnection, v.null())),
    cloudflare: v.optional(v.union(cloudflareConnection, v.null())),
    googleCloud: v.optional(v.union(googleCloudConnection, v.null())),
    posthog: v.optional(v.union(posthogConnection, v.null())),
    appleAuth: v.optional(v.union(appleAuthPatchArg, v.null())),
    googleAuth: v.optional(v.union(googleAuthConnection, v.null())),
    apple: v.optional(v.union(applePatchArg, v.null())),
    apns: v.optional(v.union(apnsPatchArg, v.null())),
    play: v.optional(v.union(playConnection, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, apple, apns, appleAuth, ...rest }) => {
    const existing = await readAccount(ctx, userId);
    const patch = slotPatch(
      {
        ...rest,
        ...(appleAuth !== undefined && {
          appleAuth:
            appleAuth === null ? null : mergeAccountAppleAuth(existing?.appleAuth, appleAuth),
        }),
        ...(apple !== undefined && {
          apple: apple === null ? null : mergeAppleStore(existing?.apple, apple),
        }),
        ...(apns !== undefined && { apns: apns === null ? null : mergeApns(existing?.apns, apns) }),
      },
      ACCOUNT_SLOTS,
    );
    if (!Object.keys(patch).length) return null;
    if (existing) await ctx.db.patch("connections", existing._id, patch);
    else if (Object.values(patch).some((val) => val !== undefined))
      await ctx.db.insert("connections", { userId, ...patch });
    return null;
  },
});

export const patchApp = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    appleAuth: v.optional(v.union(appAppleAuthPatchArg, v.null())),
    appleAuthDisabled: v.optional(v.union(v.boolean(), v.null())),
    googleAuth: v.optional(v.union(googleAuthConnection, v.null())),
    googleAuthDisabled: v.optional(v.union(v.boolean(), v.null())),
    androidKeystore: v.optional(v.union(androidKeystore, v.null())),
    androidPush: v.optional(v.union(androidPushConnection, v.null())),
    applePush: v.optional(v.union(applePushConnection, v.null())),
    appleStore: v.optional(v.union(appleStoreAppConnection, v.null())),
    playStore: v.optional(v.union(playStoreAppConnection, v.null())),
    posthog: v.optional(v.union(posthogAppConnection, v.null())),
    notificationPlatforms: v.optional(v.union(v.array(platformValidator), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, appleAuth, ...rest }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await readAppConn(ctx, appId);
    const patch = slotPatch(
      {
        ...rest,
        ...(appleAuth !== undefined && {
          appleAuth: appleAuth === null ? null : mergeAppAppleAuth(existing?.appleAuth, appleAuth),
        }),
      },
      APP_SLOTS,
    );
    if (!Object.keys(patch).length) return null;
    if (existing) {
      if (APP_SLOTS.every((k) => (k in patch ? patch[k] : existing[k]) === undefined))
        await ctx.db.delete("appConnections", existing._id);
      else await ctx.db.patch("appConnections", existing._id, patch);
    } else if (Object.values(patch).some((val) => val !== undefined))
      await ctx.db.insert("appConnections", { appId, ...patch });
    return null;
  },
});

export const updateGithubTokens = internalMutation({
  args: {
    userId: v.id("users"),
    installationId: v.string(),
    userToken: v.string(),
    refreshToken: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, installationId, userToken, refreshToken }) => {
    const saved = await readAccount(ctx, userId);
    if (saved?.github?.installationId === installationId)
      await ctx.db.patch("connections", saved._id, {
        github: { ...saved.github, userToken, ...defined({ refreshToken }) },
      });
    return null;
  },
});

export const updateCloudflareTokens = internalMutation({
  args: { ...oauthTokenPatchFields, accountId: v.string() },
  returns: v.boolean(),
  handler: (ctx, { accountId, ...rest }) =>
    patchOAuthTokens(ctx, "cloudflare", "accountId", accountId, rest),
});

export const updateGoogleCloudTokens = internalMutation({
  args: { ...oauthTokenPatchFields, subject: v.string() },
  returns: v.boolean(),
  handler: (ctx, { subject, ...rest }) =>
    patchOAuthTokens(ctx, "googleCloud", "subject", subject, rest),
});

export const updatePostHogTokens = internalMutation({
  args: { ...oauthTokenPatchFields, organizationId: v.string() },
  returns: v.boolean(),
  handler: (ctx, { organizationId, ...rest }) =>
    patchOAuthTokens(ctx, "posthog", "organizationId", organizationId, rest),
});

export const writeAppSecrets = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    rows: v.array(
      v.object({
        name: v.string(),
        value: v.union(v.string(), v.null()),
        target: v.optional(secretTarget),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, rows }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const byName = new Map((await readAppSecrets(ctx, appId)).map((r) => [r.name, r]));
    await Promise.all(
      rows.map((row) => {
        const ex = byName.get(row.name);
        if (row.value === null) return ex ? ctx.db.delete("appSecrets", ex._id) : Promise.resolve();
        const target = row.target ?? "both";
        return ex
          ? ctx.db.patch("appSecrets", ex._id, { value: row.value, target })
          : ctx.db.insert("appSecrets", { appId, name: row.name, value: row.value, target });
      }),
    );
    return null;
  },
});

export const checkPendingFlow = internalQuery({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { stateHash, provider }) => {
    const f = await findPendingFlow(ctx, stateHash, provider);
    return f?.state.kind === "pending" ? f.state.expiresAt : null;
  },
});

export const createFlow = internalMutation({
  args: {
    userId: v.id("users"),
    provider: oauthProvider,
    stateHash: v.string(),
    codeVerifier: v.optional(v.string()),
    expected: v.optional(v.string()),
  },
  returns: v.id("connectionFlows"),
  handler: async (ctx, { userId, provider, stateHash, codeVerifier, expected }) => {
    ensure(
      providerConnKey(await readAccount(ctx, userId), provider) === expected,
      "Connections changed. Retry connection.",
    );
    await supersedeFlows(ctx, userId, provider);
    return (
      await connectionFlowMachine.create(
        ctx,
        { userId, provider },
        { type: "START", stateHash, ...(codeVerifier ? { codeVerifier } : {}) },
      )
    ).id;
  },
});

export const claimFlow = internalMutation({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.object({
    flowId: v.id("connectionFlows"),
    userId: v.id("users"),
    codeVerifier: v.optional(v.string()),
  }),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await findPendingFlow(ctx, stateHash, provider);
    ensure(flow && (await ctx.db.get("users", flow.userId)), EXPIRED_MSG);
    const codeVerifier = flow.state.kind === "pending" ? flow.state.codeVerifier : undefined;
    ensure(
      (await connectionFlowMachine.trySend(ctx, flow._id, { type: "CLAIM" })).status === "done",
      EXPIRED_MSG,
    );
    return { flowId: flow._id, userId: flow.userId, ...(codeVerifier ? { codeVerifier } : {}) };
  },
});

export const saveFlow = internalMutation({
  args: {
    flowId: v.id("connectionFlows"),
    connection: v.union(
      v.object({ github: githubConnection }),
      v.object({ convex: convexConnection }),
      v.object({ cloudflare: cloudflareConnection }),
      v.object({ googleCloud: googleCloudConnection }),
      v.object({ posthog: posthogConnection }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const flow = await ctx.db.get("connectionFlows", flowId);
    const provider: OAuthProvider =
      "github" in connection
        ? "github"
        : "convex" in connection
          ? "convex"
          : "cloudflare" in connection
            ? "cloudflare"
            : "googleCloud" in connection
              ? "googleCloud"
              : "posthog";
    ensure(
      flow &&
        flow.provider === provider &&
        flow.state.kind === "claimed" &&
        (await ctx.db.get("users", flow.userId)),
      EXPIRED_MSG,
    );
    ensure(
      (await connectionFlowMachine.trySend(ctx, flowId, { type: "COMPLETE", connection }))
        .status === "done",
      EXPIRED_MSG,
    );
    return null;
  },
});

export const get = platform.internalQuery({
  platforms: true,
  description:
    "View your account-level GitHub, Convex, Cloudflare, Apple, Google, and Play connections.",
  args: { userId: v.id("users") },
  returns: accountView,
  handler: async (ctx, { userId }) => presentAccount(await readAccount(ctx, userId)),
});

export const getApp = platform.internalQuery({
  platforms: true,
  description:
    "View an app's Sign in with Apple, Sign in with Google, store readiness, OAuth callbacks, and custom secrets.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(appView, v.null()),
  handler: async (ctx, { userId, appId }) => {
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
    const origin = verified
      ? `https://${verified.hostname}`
      : (convexSiteOrigin(appConvex(app)?.siteUrl) ?? appOrigin(app.state.slug));
    const appleAuth = resolveAppleAuth(app, account, appConn),
      googleAuth = resolveGoogleAuth(app, account, appConn);
    return {
      appId,
      callbacks: {
        appleDomain: new URL(origin).hostname,
        appleReturnUrl: `${origin}/oauth/apple/callback`,
        googleRedirectUri: `${origin}/oauth/google/callback`,
      },
      appleAuth: {
        ready: appleAuth.ready,
        source: appleAuth.source,
        ...(appleAuth.servicesId && { servicesId: appleAuth.servicesId }),
      },
      googleAuth: {
        ready: googleAuth.ready,
        source: googleAuth.source,
        ...(googleAuth.clientId && { clientId: googleAuth.clientId }),
      },
      apple: {
        ready: Boolean(account?.apple),
        testflightReady: Boolean(account?.apple?.iosCert),
        notarizationReady: Boolean(account?.apple?.macosCert),
      },
      play: {
        ready: Boolean(account?.play),
        ...(appConn?.androidKeystore && { keystoreAlias: appConn.androidKeystore.alias }),
      },
      androidPush: presentAndroidPush(appConn?.androidPush),
      applePush: appConn?.applePush ?? null,
      appleStore: presentAppleStoreLink(appConn?.appleStore),
      playStore: presentPlayStoreLink(appConn?.playStore),
      posthog: presentPostHogApp(appConn?.posthog?.active ? appConn.posthog : undefined),
      secrets: secrets
        .map(({ _id, name, target }) => ({ _id, name, target }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
});

export const startFlow = platform.internalAction({
  platforms: true,
  description:
    "Start a private GitHub, Convex, Cloudflare, Google Cloud, or PostHog OAuth connection flow and return its authorization link.",
  args: { userId: v.id("users"), provider: oauthProvider },
  returns: v.object({ url: v.string(), fallbackUrl: v.optional(v.string()) }),
  handler: async (ctx, { userId, provider }) => {
    const account = await ctx.runQuery(internal.connections.internal.getAccountRow, { userId }),
      state = crypto.randomUUID();
    const pkce = provider === "posthog" ? await createPkcePair() : null;
    const sealedVerifier = pkce
      ? await sealSecret(userId, SCOPES.posthogPkce, pkce.codeVerifier)
      : undefined;
    await ctx.runMutation(internal.connections.internal.createFlow, {
      userId,
      provider,
      stateHash: await hashState(state),
      ...(sealedVerifier ? { codeVerifier: sealedVerifier } : {}),
      expected: providerConnKey(account, provider),
    });
    return provider === "convex"
      ? convexFlowUrl(state)
      : provider === "cloudflare"
        ? cloudflareFlowUrl(state)
        : provider === "googleCloud"
          ? googleCloudFlowUrl(state)
          : provider === "posthog"
            ? posthogFlowUrl(state, pkce!.codeChallenge)
            : githubFlowUrls(state);
  },
});

export const save = platform.internalAction({
  platforms: true,
  description:
    "Save or update account-level Apple Sign-In, Google Sign-In, App Store Connect / macOS certs, Apple Push (APNs), or Google Play credentials.",
  args: {
    userId: v.id("users"),
    appleAuth: v.optional(accountAppleAuthArg),
    googleAuth: v.optional(googleAuthArg),
    apple: v.optional(appleStoreArg),
    apns: v.optional(apnsArg),
    play: v.optional(v.object({ serviceAccount: v.string() })),
  },
  returns: accountView,
  handler: async (
    ctx,
    { userId, appleAuth, googleAuth, apple, apns, play },
  ): Promise<Infer<typeof accountView>> => {
    const [aAuth, gAuth, aStore, apnsSealed, playSealed] = await Promise.all([
      appleAuth ? sealAccountAppleAuth(userId, appleAuth) : undefined,
      googleAuth ? sealGoogleAuth(userId, SCOPES.googleAuth, googleAuth) : undefined,
      apple ? sealAppleStore(ctx, userId, apple) : undefined,
      apns ? sealApns(userId, apns) : undefined,
      play ? sealPlayAccount(userId, play.serviceAccount) : undefined,
    ]);
    const patch = defined({
      appleAuth: aAuth,
      googleAuth: gAuth,
      apple: aStore,
      apns: apnsSealed,
      play: playSealed,
    });
    if (Object.keys(patch).length) {
      await ctx.runMutation(internal.connections.internal.patchAccount, { userId, ...patch });
      if (patch.apns || patch.apple)
        await ctx.runMutation(internal.notifications.internal.resumeAwaiting, {
          userId,
          provider: "applePush",
        });
    }
    return presentAccount(
      await ctx.runQuery(internal.connections.internal.getAccountRow, { userId }),
    );
  },
});

export const disconnect = platform.internalMutation({
  platforms: true,
  description:
    "Disconnect an account-level connection, Apple signing certificate, or APNs environment key.",
  args: { userId: v.id("users"), slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { userId, slot }) => {
    const saved = await readAccount(ctx, userId);
    if (
      slot === "github" ||
      slot === "convex" ||
      slot === "cloudflare" ||
      slot === "googleCloud" ||
      slot === "posthog"
    )
      await supersedeFlows(ctx, userId, slot);
    if (!saved) return null;
    const certKey =
      slot === "appleIosCert" ? "iosCert" : slot === "appleMacosCert" ? "macosCert" : null;
    if (certKey) {
      if (saved.apple?.[certKey])
        await ctx.db.patch("connections", saved._id, {
          apple: { ...saved.apple, [certKey]: undefined },
        });
      return null;
    }
    let clearedApns = slot === "apns";
    if (slot === "apnsProduction" || slot === "apnsSandbox") {
      if (!saved.apns) return null;
      const next = {
        ...saved.apns,
        [slot === "apnsProduction" ? "production" : "sandbox"]: undefined,
      };
      clearedApns = !next.production && !next.sandbox;
      await ctx.db.patch("connections", saved._id, { apns: clearedApns ? undefined : next });
    } else {
      await ctx.db.patch("connections", saved._id, { [slot]: undefined });
    }
    if (slot === "googleCloud" || clearedApns)
      await ctx.runMutation(internal.notifications.internal.pauseMissingCredentials, {
        userId,
        provider: slot === "googleCloud" ? "androidPush" : "applePush",
      });
    return null;
  },
});

const resolveDisabledFlag = (disabled: boolean | undefined, clearWhenUnset: boolean) =>
  disabled !== undefined ? disabled || null : clearWhenUnset ? null : undefined;

export const setApp = platform.internalAction({
  platforms: true,
  description:
    "Configure or clear per-app Sign in with Apple, Sign in with Google, or Android upload keystore, and optionally sync to GitHub and Convex.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    appleAuth: v.optional(v.union(appAppleAuthArg, v.null())),
    appleAuthDisabled: v.optional(v.boolean()),
    googleAuth: v.optional(v.union(googleAuthArg, v.null())),
    googleAuthDisabled: v.optional(v.boolean()),
    androidKeystore: v.optional(v.union(keystoreArg, v.null())),
    sync: v.optional(v.boolean()),
  },
  returns: v.object({ appId: v.id("apps"), synced: v.optional(syncView) }),
  handler: async (
    ctx,
    {
      userId,
      appId,
      appleAuth,
      appleAuthDisabled,
      googleAuth,
      googleAuthDisabled,
      androidKeystore: ksArg,
      sync,
    },
  ): Promise<{ appId: Id<"apps">; synced?: Infer<typeof syncView> }> => {
    await requireAppCtx(ctx, userId, appId);
    const [aAuth, gAuth, ks] = await Promise.all([
      nullable(appleAuth, (i) => sealAppAppleAuth(userId, appId, i)),
      nullable(googleAuth, (i) => sealGoogleAuth(userId, SCOPES.appGoogleAuth(appId), i)),
      nullable(ksArg, (i) => sealAndroidKeystore(userId, appId, i)),
    ]);
    await ctx.runMutation(internal.connections.internal.patchApp, {
      userId,
      appId,
      ...defined({
        appleAuth: aAuth,
        appleAuthDisabled: resolveDisabledFlag(appleAuthDisabled, aAuth !== undefined),
        googleAuth: gAuth,
        googleAuthDisabled: resolveDisabledFlag(googleAuthDisabled, Boolean(gAuth)),
        androidKeystore: ks,
      }),
    });
    return sync
      ? {
          appId,
          synced: await runAppSync(ctx, userId, appId, {
            clearUnconfiguredAuth:
              aAuth === null ||
              appleAuthDisabled === true ||
              gAuth === null ||
              googleAuthDisabled === true,
            clearRemovedKeystore: ks === null,
          }),
        }
      : { appId };
  },
});

export const setSecret = platform.internalAction({
  platforms: true,
  description: "Store a custom app secret and optionally sync it to GitHub Actions and/or Convex.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    name: v.string(),
    value: v.string(),
    target: secretTarget,
    sync: v.optional(v.boolean()),
  },
  returns: v.object({
    name: v.string(),
    target: secretTarget,
    syncedGithub: v.boolean(),
    syncedConvex: v.boolean(),
  }),
  handler: async (
    ctx,
    { userId, appId, name: rawName, value, target, sync },
  ): Promise<{
    name: string;
    target: Infer<typeof secretTarget>;
    syncedGithub: boolean;
    syncedConvex: boolean;
  }> => {
    const name = secretName(rawName);
    await ctx.runMutation(internal.connections.internal.writeAppSecrets, {
      userId,
      appId,
      rows: [
        { name, value: await sealSecret(userId, SCOPES.appSecret(appId, name), value), target },
      ],
    });
    if (!(sync ?? true)) return { name, target, syncedGithub: false, syncedConvex: false };
    const appCtx = await requireAppCtx(ctx, userId, appId);
    const { githubSynced, convexSynced } = await pushIndependent(
      ctx,
      userId,
      appCtx,
      target !== "convex" ? [{ name, value }] : [],
      target !== "github" ? [{ name, value }] : [],
      name === "APPLE_APP_ID" && target !== "convex" && appCtx.appConn?.appleStore?.appleAppIdSynced
        ? async (succeeded) => {
            if (succeeded.has("APPLE_APP_ID")) {
              await ctx.runMutation(internal.connections.internal.setAppleAppIdSynced, {
                appId,
                synced: false,
              });
            }
          }
        : undefined,
    );
    return {
      name,
      target,
      syncedGithub: githubSynced.includes(name),
      syncedConvex: convexSynced.includes(name),
    };
  },
});

export const removeSecret = platform.internalAction({
  platforms: true,
  description:
    "Delete a custom app secret locally and optionally remove it from GitHub Actions and Convex.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    name: v.string(),
    syncRemote: v.optional(v.boolean()),
  },
  returns: v.object({ removed: v.boolean() }),
  handler: async (
    ctx,
    { userId, appId, name: rawName, syncRemote },
  ): Promise<{ removed: boolean }> => {
    const name = secretName(rawName),
      appCtx = await requireAppCtx(ctx, userId, appId),
      existing = appCtx.secrets.find((s) => s.name === name);
    if (!existing) return { removed: false };
    if (syncRemote)
      await pushIndependent(
        ctx,
        userId,
        appCtx,
        existing.target !== "convex" ? [{ name, value: null }] : [],
        existing.target !== "github" && name !== "CONVEX_DEPLOY_KEY" ? [{ name, value: null }] : [],
        name === "APPLE_APP_ID" &&
          existing.target !== "convex" &&
          appCtx.appConn?.appleStore?.appleAppIdSynced
          ? async (succeeded) => {
              if (succeeded.has("APPLE_APP_ID")) {
                await ctx.runMutation(internal.connections.internal.setAppleAppIdSynced, {
                  appId,
                  synced: false,
                });
              }
            }
          : undefined,
      );
    await ctx.runMutation(internal.connections.internal.writeAppSecrets, {
      userId,
      appId,
      rows: [{ name, value: null }],
    });
    return { removed: true };
  },
});

export const syncApp = platform.internalAction({
  platforms: true,
  description:
    "Sync an app's store signing certs, notarization, Sign in with Apple/Google, IAP credentials, and custom secrets to GitHub Actions and Convex.",
  args: { userId: v.id("users"), appId: v.id("apps"), includeIap: v.optional(v.boolean()) },
  returns: syncView,
  handler: (ctx, { userId, appId, includeIap }) => runAppSync(ctx, userId, appId, { includeIap }),
});
