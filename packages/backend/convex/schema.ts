import { authTables } from "@disposabl/kit/server/auth/schema";
import { feedbackTables } from "@disposabl/kit/server/feedback";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  appFeature,
  appMemberRole,
  appVisibility,
  connectionFlowState,
  deploymentType,
  oauthProvider,
  platform,
  v2AppPublishState,
  v2AppState,
  v2DeploymentState,
  v2DomainState,
  v2PreviewState,
  v2PublishStore,
} from "./states";

export const secretTarget = v.union(v.literal("github"), v.literal("convex"), v.literal("both"));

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
export const v2Cloudflare = v.object({
  accountId: v.string(),
  accountName: v.string(),
  accessToken: sealed,
  refreshToken: v.optional(sealed),
  expiresAt: v.optional(v.number()),
});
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
    cloudflare: v.optional(v2Cloudflare),
    appleAuth: v.optional(v2AppleAuth),
    googleAuth: v.optional(v2GoogleAuth),
    apple: v.optional(v2Apple),
    play: v.optional(v2Play),
  }).index("by_userId", ["userId"]),

  v2AppConnections: defineTable({
    appId: v.id("v2Apps"),
    appleAuth: v.optional(v2AppAppleAuth),
    appleAuthDisabled: v.optional(v.boolean()),
    googleAuth: v.optional(v2GoogleAuth),
    googleAuthDisabled: v.optional(v.boolean()),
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
    appId: v.id("v2Apps"),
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

  v2Domains: defineTable({
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    hostname: v.string(),
    apexDomain: v.string(),
    isApex: v.boolean(),
    deploymentName: v.string(),
    state: v2DomainState,
  })
    .index("by_appId_and_hostname", ["appId", "hostname"])
    .index("by_hostname", ["hostname"])
    .index("by_userId", ["userId"])
    .index("by_state_nextCheckAt", ["state.kind", "state.nextCheckAt"]),

  v2AppPublishes: defineTable({
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    store: v2PublishStore,
    state: v2AppPublishState,
  })
    .index("by_appId_and_store", ["appId", "store"])
    .index("by_appId_and_state", ["appId", "state.kind"])
    .index("by_userId", ["userId"]),
});
