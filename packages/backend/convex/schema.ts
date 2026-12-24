import { authTables } from "@disposabl/kit/server/auth/schema";
import { mobileStore } from "@disposabl/kit/server/payments/config";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  agentThreadState,
  appDomainState,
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
} from "./states";

export { provider } from "./states";
export const github = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.object({ id: v.number(), login: v.string() }),
  sealedUserToken: v.optional(v.string()),
  sealedRefreshToken: v.optional(v.string()),
});
export const convex = v.object({ teamId: v.number(), teamSlug: v.string(), sealedAccessToken: v.string() });
export const apple = v.object({
  issuerId: v.string(),
  sealedCredentials: v.string(),
  macos: v.optional(v.object({ sealedIdentity: v.string(), expiresAt: v.number() })),
});
export const appleAuth = v.object({
  teamId: v.string(),
  keyId: v.string(),
  defaultServicesId: v.optional(v.string()),
  sealedPrivateKey: v.string(),
  updatedAt: v.number(),
});
export const googleAuth = v.object({
  clientId: v.string(),
  sealedClientSecret: v.string(),
  updatedAt: v.number(),
});
export const appAuthSettings = v.object({
  appleEnabled: v.optional(v.boolean()),
  appleServicesId: v.optional(v.string()),
  googleEnabled: v.optional(v.boolean()),
  googleMode: v.optional(v.union(v.literal("account"), v.literal("custom"))),
});
export const play = v.object({ clientEmail: v.string(), sealedCredentials: v.string() });
export const secretTarget = v.union(v.literal("github"), v.literal("convex"), v.literal("both"));

export default defineSchema({
  ...authTables,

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

  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(github),
    convex: v.optional(convex),
    apple: v.optional(apple),
    appleAuth: v.optional(appleAuth),
    googleAuth: v.optional(googleAuth),
    play: v.optional(play),
  }).index("by_userId", ["userId"]),

  connectionFlows: defineTable({
    userId: v.id("users"),
    provider: oauthProvider,
    state: connectionFlowState,
  })
    .index("by_stateHash", ["state.stateHash"])
    .index("by_userId_and_provider_and_state", ["userId", "provider", "state.kind"])
    .index("by_state_expiresAt", ["state.kind", "state.expiresAt"]),

  agentThreads: defineTable({
    userId: v.id("users"),
    threadId: v.string(),
    state: agentThreadState,
    lastInputTokens: v.number(),
    lastCachedInputTokens: v.number(),
    lastOutputTokens: v.number(),
    lastCostUsd: v.number(),
    totalInputTokens: v.number(),
    totalCachedInputTokens: v.number(),
    totalOutputTokens: v.number(),
    totalCostUsd: v.number(),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- tracks latest user message order to skip steering DB scans
    lastUserOrder: v.optional(v.number()),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- coordinates 5-minute warm sandbox idle teardown
    lastTurnFinishedAt: v.optional(v.number()),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- sub-cent AI cost remainder awaiting the next whole credit deduction
    pendingAiNanos: v.optional(v.number()),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- tracks active Boat sandbox compute metering heartbeat
    sandboxBillingActive: v.optional(v.boolean()),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- timestamp through which Boat sandbox compute minutes have been billed
    sandboxBilledThroughAt: v.optional(v.number()),
  }).index("by_userId", ["userId"]),

  fxSessions: defineTable({
    userId: v.id("users"),
    threadId: v.string(),
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.optional(v.string()),
    checkpointStorageId: v.optional(v.id("_storage")),
  }).index("by_threadId", ["threadId"]),

  fxJournal: defineTable({
    threadId: v.string(),
    seq: v.number(),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    storageId: v.optional(v.id("_storage")),
  })
    .index("by_threadId_and_seq", ["threadId", "seq"])
    .index("by_threadId_and_key", ["threadId", "idempotencyKey"]),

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
    feedbackKeyHash: v.optional(v.string()),
    activePreviewCount: v.optional(v.number()),
    latestDeployments: v.optional(v.array(presentedDeployment)),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"])
    .index("by_feedbackKeyHash", ["feedbackKeyHash"]),

  appSecrets: defineTable({
    userId: v.id("users"),
    appId: v.id("apps"),
    name: v.string(),
    sealedValue: v.string(),
    target: secretTarget,
    fingerprint: v.string(),
    syncedGithubAt: v.optional(v.number()),
    syncedConvexAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_appId_and_name", ["appId", "name"]),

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

  cubicleSandboxes: defineTable({
    ownerId: v.string(),
    key: v.string(),
    boxId: v.string(),
    boxName: v.string(),
    org: v.optional(v.string()),
    status: v.string(),
    snapshotId: v.optional(v.string()),
    size: v.optional(v.string()),
    memorySaved: v.optional(v.boolean()),
    failure: v.optional(v.string()),
    previewPort: v.optional(v.number()),
    previewUrl: v.optional(v.string()),
    previewToken: v.optional(v.string()),
    previewBrowserUrl: v.optional(v.string()),
    previewExpiresAt: v.optional(v.string()),
    sshHost: v.optional(v.string()),
    sshCommand: v.optional(v.string()),
    sshHostKey: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_ownerId_key", ["ownerId", "key"])
    .index("by_boxId", ["boxId"]),

  // ############################################################################
  // ============================================================================
  // ////////////////////////////////////////////////////////////////////////////
  // ****************************************************************************
  // ----------------------------------------------------------------------------
  // ::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
  //
  //      VV          VV     222222222222222
  //      VV          VV    22222222222222222
  //      VV          VV    22             22
  //       VV        VV                  222
  //       VV        VV                2222
  //        VV      VV              22222
  //        VV      VV           22222
  //         VV    VV          22222
  //         VV    VV        22222
  //          VV  VV       22222
  //           VVVV       2222222222222222222
  //            VV        2222222222222222222
  //
  // ::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
  // ----------------------------------------------------------------------------
  // ****************************************************************************
  // ////////////////////////////////////////////////////////////////////////////
  // ============================================================================
  // ############################################################################

  cubicleSandboxesV2: defineTable({
    ownerId: v.string(),
    key: v.string(),
    boxId: v.string(),
    boxName: v.string(),
    org: v.optional(v.string()),
    status: v.string(),
    snapshotId: v.optional(v.string()),
    size: v.optional(v.string()),
    memorySaved: v.optional(v.boolean()),
    failure: v.optional(v.string()),
    previewPort: v.optional(v.number()),
    previewUrl: v.optional(v.string()),
    previewToken: v.optional(v.string()),
    previewBrowserUrl: v.optional(v.string()),
    previewExpiresAt: v.optional(v.string()),
    sshHost: v.optional(v.string()),
    sshCommand: v.optional(v.string()),
    sshHostKey: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_ownerId_key", ["ownerId", "key"])
    .index("by_boxId", ["boxId"]),
});
