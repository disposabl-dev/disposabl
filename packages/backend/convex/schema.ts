import { authTables } from "@disposabl/kit/server/auth/schema";
import { feedbackTables } from "@disposabl/kit/server/feedback";
import { mobileStore } from "@disposabl/kit/server/payments/config";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  appDomainState,
  appFeature,
  appMemberRole,
  appVisibility,
  connectionFlowState,
  deploymentState,
  deploymentType,
  domainRoutingMode,
  domainSource,
  oauthProvider,
  platform,
  presentedDeployment,
  previewState,
  previewVerification,
  proofItem,
  v2AppState,
  v2DeploymentState,
  v2PreviewState,
} from "./states";

export const appAuthSettings = v.object({
  appleEnabled: v.optional(v.boolean()),
  appleServicesId: v.optional(v.string()),
  googleEnabled: v.optional(v.boolean()),
  googleMode: v.optional(v.union(v.literal("account"), v.literal("custom"))),
});
export const secretTarget = v.union(v.literal("github"), v.literal("convex"), v.literal("both"));
export const v2AppId = v.union(v.id("apps"), v.id("v2Apps"));

// === V2 Connections ===
const sealed = v.string();
export const v2Github = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.object({ id: v.number(), login: v.string() }),
  userToken: v.optional(sealed),
  refreshToken: v.optional(sealed),
});
export const v2Convex = v.object({ teamId: v.number(), teamSlug: v.string(), accessToken: sealed });
export const v2AppleAuth = v.object({ teamId: v.string(), keyId: v.string(), privateKey: sealed });
export const v2AppAppleAuth = v.object({
  servicesId: v.string(),
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(sealed),
});
export const v2GoogleAuth = v.object({ clientId: v.string(), clientSecret: sealed });
export const v2AppleIosCert = v.object({ sha1: v.string(), expiresAt: v.number(), p12: sealed });
export const v2AppleMacosCert = v.object({ identity: v.string(), expiresAt: v.number(), p12: sealed });
export const v2Apple = v.object({ issuerId: v.string(), keyId: v.string(), apiKey: sealed, iosCert: v.optional(v2AppleIosCert), macosCert: v.optional(v2AppleMacosCert) });
export const v2Play = v.object({ clientEmail: v.string(), serviceAccount: sealed });
export const v2AndroidKeystore = v.object({ alias: v.string(), keystore: sealed });

export default defineSchema({
  ...authTables,
  ...feedbackTables,

  testOrders: defineTable({
    userId: v.id("users"),
    productId: v.string(),
    store: mobileStore,
  }),
  legacySubscriptions: defineTable({ userId: v.id("users"), reference: v.string() }).index("by_reference", [
    "reference",
  ]),
  storeAccounts: defineTable({ userId: v.id("users"), token: v.string() })
    .index("by_user", ["userId"])
    .index("by_token", ["token"]),

  apps: defineTable({
    userId: v.id("users"),
    name: v.string(),
    slug: v.string(),
    packageName: v.optional(v.string()),
    iconStorageId: v.optional(v.id("_storage")),
    platforms: v.array(platform),
    features: v.optional(v.array(v.literal("authentication"))),
    authSettings: v.optional(appAuthSettings),
    githubOwner: v.string(),
    githubInstallationId: v.optional(v.string()),
    githubRepoName: v.string(),
    githubRepositoryId: v.number(),
    convexProjectId: v.number(),
    convexSiteUrl: v.optional(v.string()),
    // deprecated: retained for existing apps documents until backfilled
    feedbackKeyHash: v.optional(v.string()),
    activePreviewCount: v.optional(v.number()),
    latestDeployments: v.optional(v.array(presentedDeployment)),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"])
    .index("by_convexSiteUrl", ["convexSiteUrl"]),

  appDomains: defineTable({
    userId: v.id("users"),
    appId: v.id("apps"),
    hostname: v.string(),
    apexDomain: v.string(),
    isApex: v.boolean(),
    routingMode: domainRoutingMode,
    source: domainSource,
    isPrimary: v.boolean(),
    verificationToken: v.string(),
    state: appDomainState,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_hostname", ["hostname"])
    .index("by_appId_and_hostname", ["appId", "hostname"])
    .index("by_state_nextCheckAt", ["state.kind", "state.nextCheckAt"]),

  domainSearchRateLimits: defineTable({
    userId: v.id("users"),
    windowTimestamps: v.array(v.number()),
    dayKey: v.string(),
    dayCount: v.number(),
    updatedAt: v.number(),
  }).index("by_userId", ["userId"]),

  previews: defineTable({
    appId: v.id("apps"),
    previewSlug: v.string(),
    hostname: v.string(),
    state: previewState,
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- branch ref metadata is optional in every preview state
    branchId: v.optional(v.string()),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- visual proof attachments may be added in any preview state
    proofs: v.optional(v.array(proofItem)),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- verification metrics are independent of preview publish state
    verification: v.optional(previewVerification),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- cached preview deployment origin for single-read gateway routing
    convexSiteUrl: v.optional(v.string()),
  })
    .index("by_appId_and_previewSlug", ["appId", "previewSlug"])
    .index("by_appId_and_state", ["appId", "state.kind"])
    .index("by_appId_and_branchId", ["appId", "branchId"])
    .index("by_hostname", ["hostname"])
    .index("by_convexSiteUrl", ["convexSiteUrl"])
    .index("by_state", ["state.kind"]),

  deployments: defineTable({
    appId: v.id("apps"),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- production deployments have no preview row in any state
    previewId: v.optional(v.id("previews")),
    environment: v.union(v.literal("preview"), v.literal("production")),
    platform,
    commitSha: v.string(),
    type: deploymentType,
    state: deploymentState,
  })
    .index("by_commit", ["appId", "previewId", "commitSha", "platform", "type"])
    .index("by_target", [
      "appId",
      "environment",
      "previewId",
      "platform",
      "state.runCreatedAt",
      "state.runId",
      "state.updatedAt",
    ])
    .index("by_target_and_type_and_status", [
      "appId",
      "environment",
      "previewId",
      "platform",
      "type",
      "state.kind",
      "state.runCreatedAt",
      "state.runId",
      "state.updatedAt",
    ])
    .index("by_state_staleAt", ["state.kind", "state.staleAt"]),

  benchmarkEvents: defineTable({
    ts: v.number(),
    category: v.string(),
    event: v.string(),
    userId: v.optional(v.string()),
    threadId: v.optional(v.string()),
    appId: v.optional(v.string()),
    runId: v.optional(v.number()),
    durationMs: v.optional(v.number()),
    data: v.optional(v.any()),
  }).index("by_ts", ["ts"]),

  // === V2 ===
  v2Apps: defineTable({
    userId: v.id("users"),
    idempotencyKey: v.string(),
    name: v.string(),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- custom app icon is optional in every app state
    iconStorageId: v.optional(v.id("_storage")),
    platforms: v.array(platform),
    features: v.array(appFeature),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- defaults to private when omitted on older rows
    visibility: v.optional(appVisibility),
    state: v2AppState,
  })
    .index("by_userId_and_state", ["userId", "state.kind"])
    .index("by_userId_and_idempotencyKey", ["userId", "idempotencyKey"])
    .index("by_slug", ["state.slug"])
    .index("by_visibility_and_state", ["visibility", "state.kind"])
    .index("by_githubRepositoryId", ["state.github.repositoryId"])
    .index("by_convexSiteUrl", ["state.convex.siteUrl"])
    .index("by_state_deadlineAt", ["state.kind", "state.deadlineAt"])
    .index("by_state_nextRetryAt", ["state.kind", "state.nextRetryAt"]),

  v2AppMembers: defineTable({
    appId: v.id("v2Apps"),
    email: v.string(),
    role: appMemberRole,
    invitedBy: v.id("users"),
    invitedAt: v.number(),
  })
    .index("by_appId_and_email", ["appId", "email"])
    .index("by_email", ["email"]),

  v2Connections: defineTable({
    userId: v.id("users"),
    github: v.optional(v2Github),
    convex: v.optional(v2Convex),
    appleAuth: v.optional(v2AppleAuth),
    googleAuth: v.optional(v2GoogleAuth),
    apple: v.optional(v2Apple),
    play: v.optional(v2Play),
  }).index("by_userId", ["userId"]),

  v2AppConnections: defineTable({
    appId: v2AppId,
    appleAuth: v.optional(v2AppAppleAuth),
    googleAuth: v.optional(v2GoogleAuth),
    androidKeystore: v.optional(v2AndroidKeystore),
  }).index("by_appId", ["appId"]),

  v2ConnectionFlows: defineTable({
    userId: v.id("users"),
    provider: oauthProvider,
    state: connectionFlowState,
  })
    .index("by_stateHash", ["state.stateHash"])
    .index("by_userId_and_provider_and_state", ["userId", "provider", "state.kind"])
    .index("by_state_expiresAt", ["state.kind", "state.expiresAt"]),

  v2AppSecrets: defineTable({
    appId: v2AppId,
    name: v.string(),
    value: sealed,
    target: secretTarget,
  }).index("by_appId_and_name", ["appId", "name"]),

  v2Previews: defineTable({
    appId: v.id("v2Apps"),
    slug: v.string(),
    branch: v.string(),
    hostname: v.string(),
    state: v2PreviewState,
  })
    .index("by_appId_and_slug", ["appId", "slug"])
    .index("by_appId_and_state", ["appId", "state.kind"])
    .index("by_appId_and_branch", ["appId", "branch"])
    .index("by_hostname", ["hostname"])
    .index("by_siteUrl", ["state.siteUrl"])
    .index("by_state_archiveAt", ["state.kind", "state.archiveAt"])
    .index("by_state_pauseRetryAt", ["state.kind", "state.pauseRetryAt"]),

  v2Deployments: defineTable({
    appId: v.id("v2Apps"),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- production deployments have no preview row in any state
    previewId: v.optional(v.id("v2Previews")),
    platform,
    commitSha: v.string(),
    type: deploymentType,
    state: v2DeploymentState,
  })
    .index("by_commit", ["appId", "previewId", "commitSha", "platform", "type"])
    .index("by_target", ["appId", "previewId", "platform", "state.runId"])
    .index("by_target_and_status", ["appId", "previewId", "platform", "type", "state.kind", "state.runId"])
    .index("by_state_staleAt", ["state.kind", "state.staleAt"]),
});
