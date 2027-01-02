import { authTables } from "@disposabl/kit/server/auth/schema";
import { feedbackTables } from "@disposabl/kit/server/feedback";
import { result as pushResult } from "@disposabl/kit/server/notifications/schema";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  analyticsErrorView,
  appFeature,
  appMemberRole,
  appState,
  appVisibility,
  connectionFlowState,
  deploymentState,
  deploymentType,
  domainState,
  notificationProviderState,
  oauthProvider,
  platform,
  posthogIntegrationsStatus,
  posthogRegion,
  previewState,
  publishChangeOp,
  publishDraftState,
  publishEventKind,
  publishEventSource,
  publishStoreKind,
  publishStoreState,
  publishSubjectType,
  publishSubmissionState,
  pushProvider,
} from "./states";

export const secretTarget = v.union(v.literal("github"), v.literal("convex"), v.literal("both"));
const sealed = v.string();
export const githubConnection = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.object({ id: v.number(), login: v.string() }),
  userToken: v.optional(sealed),
  refreshToken: v.optional(sealed),
});
export const convexConnection = v.object({
  teamId: v.number(),
  teamSlug: v.string(),
  accessToken: sealed,
});
export const cloudflareConnection = v.object({
  accountId: v.string(),
  accountName: v.string(),
  accessToken: sealed,
  refreshToken: v.optional(sealed),
  expiresAt: v.optional(v.number()),
});
export const appleAuthConnection = v.object({
  teamId: v.string(),
  keyId: v.string(),
  privateKey: sealed,
});
export const appAppleAuthConnection = v.object({
  servicesId: v.string(),
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(sealed),
});
export const googleAuthConnection = v.object({ clientId: v.string(), clientSecret: sealed });
export const appleIosCert = v.object({ sha1: v.string(), expiresAt: v.number(), p12: sealed });
export const appleMacosCert = v.object({
  identity: v.string(),
  expiresAt: v.number(),
  p12: sealed,
});
export const appleConnection = v.object({
  issuerId: v.string(),
  keyId: v.string(),
  apiKey: sealed,
  iosCert: v.optional(appleIosCert),
  macosCert: v.optional(appleMacosCert),
});
export const playConnection = v.object({ clientEmail: v.string(), serviceAccount: sealed });
export const googleCloudConnection = v.object({
  email: v.string(),
  subject: v.string(),
  accessToken: sealed,
  refreshToken: v.optional(sealed),
  expiresAt: v.optional(v.number()),
  scopes: v.array(v.string()),
  connectedAt: v.number(),
});
export const posthogConnection = v.object({
  region: posthogRegion,
  apiHost: v.string(),
  ingestHost: v.string(),
  organizationId: v.string(),
  organizationName: v.string(),
  email: v.optional(v.string()),
  accessToken: sealed,
  refreshToken: v.optional(sealed),
  expiresAt: v.optional(v.number()),
  scopes: v.array(v.string()),
  connectedAt: v.number(),
});
export const posthogAppConnection = v.object({
  active: v.boolean(),
  projectId: v.number(),
  projectName: v.string(),
  organizationId: v.string(),
  region: posthogRegion,
  apiHost: v.string(),
  ingestHost: v.string(),
  projectToken: sealed,
  personalApiKey: v.optional(sealed),
  convexLogsIntegrationId: v.optional(v.string()),
  convexErrorsIntegrationId: v.optional(v.string()),
  convexIntegrationsStatus: v.optional(posthogIntegrationsStatus),
  convexIntegrationsNote: v.optional(v.string()),
  provisionedAt: v.number(),
});
export const posthogPendingConfig = v.object({
  projectId: v.optional(v.number()),
  personalApiKey: v.optional(v.union(sealed, v.null())),
  requestedAt: v.number(),
});
export const posthogCreatingLease = v.object({
  configSeq: v.number(),
  expiresAt: v.number(),
  waitingConfigSeq: v.optional(v.number()),
});
export const posthogProvisioningMarker = v.object({
  configSeq: v.number(),
  expiresAt: v.number(),
});
export const apnsKey = v.object({ keyId: v.string(), privateKey: sealed });
export const apnsConnection = v.object({
  teamId: v.string(),
  production: v.optional(apnsKey),
  sandbox: v.optional(apnsKey),
});
export const androidPushConnection = v.object({
  projectId: v.string(),
  projectNumber: v.string(),
  androidAppId: v.string(),
  packageName: v.string(),
  googleServicesJson: v.optional(sealed),
});
export const applePushConnection = v.object({
  bundleId: v.string(),
  teamId: v.string(),
  bundleResourceId: v.string(),
});
export const appleStoreAppConnection = v.object({
  bundleId: v.string(),
  externalId: v.optional(v.string()),
  webhookId: v.optional(v.string()),
  webhookToken: v.optional(v.string()),
  webhookSecret: v.optional(sealed),
  webhookWarning: v.optional(v.string()),
  emailToken: v.optional(v.string()),
  appleAppIdSynced: v.optional(v.boolean()),
});
export const playStoreAppConnection = v.object({
  packageName: v.string(),
  managedPublishingDetected: v.optional(v.boolean()),
  emailToken: v.optional(v.string()),
});
export const androidKeystore = v.object({ alias: v.string(), keystore: sealed });

export default defineSchema({
  ...authTables,
  ...feedbackTables,
  apps: defineTable({
    userId: v.id("users"),
    idempotencyKey: v.string(),
    name: v.string(),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- custom app icon is optional in every app state
    iconStorageId: v.optional(v.id("_storage")),
    platforms: v.array(platform),
    features: v.array(appFeature),
    visibility: appVisibility,
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- monotonic notification config sequence is optional in every app state
    notificationConfigSeq: v.optional(v.number()),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- monotonic analytics config sequence is optional in every app state
    analyticsConfigSeq: v.optional(v.number()),
    state: appState,
  })
    .index("by_userId_and_state", ["userId", "state.kind"])
    .index("by_userId_and_idempotencyKey", ["userId", "idempotencyKey"])
    .index("by_slug", ["state.slug"])
    .index("by_visibility_and_state", ["visibility", "state.kind"])
    .index("by_githubRepositoryId", ["state.github.repositoryId"])
    .index("by_convexSiteUrl", ["state.convex.siteUrl"])
    .index("by_state_deadlineAt", ["state.kind", "state.deadlineAt"])
    .index("by_state_nextRetryAt", ["state.kind", "state.nextRetryAt"]),

  appMembers: defineTable({
    appId: v.id("apps"),
    email: v.string(),
    role: appMemberRole,
    invitedBy: v.id("users"),
    invitedAt: v.number(),
  })
    .index("by_appId_and_email", ["appId", "email"])
    .index("by_email", ["email"]),

  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(githubConnection),
    convex: v.optional(convexConnection),
    cloudflare: v.optional(cloudflareConnection),
    appleAuth: v.optional(appleAuthConnection),
    googleAuth: v.optional(googleAuthConnection),
    apple: v.optional(appleConnection),
    play: v.optional(playConnection),
    googleCloud: v.optional(googleCloudConnection),
    posthog: v.optional(posthogConnection),
    apns: v.optional(apnsConnection),
    analyticsOptOut: v.optional(v.boolean()),
  }).index("by_userId", ["userId"]),

  appConnections: defineTable({
    appId: v.id("apps"),
    appleAuth: v.optional(appAppleAuthConnection),
    appleAuthDisabled: v.optional(v.boolean()),
    googleAuth: v.optional(googleAuthConnection),
    googleAuthDisabled: v.optional(v.boolean()),
    androidKeystore: v.optional(androidKeystore),
    androidPush: v.optional(androidPushConnection),
    applePush: v.optional(applePushConnection),
    appleStore: v.optional(appleStoreAppConnection),
    playStore: v.optional(playStoreAppConnection),
    posthog: v.optional(posthogAppConnection),
    posthogPending: v.optional(posthogPendingConfig),
    posthogError: v.optional(analyticsErrorView),
    posthogCreatingLease: v.optional(posthogCreatingLease),
    posthogProvisioning: v.optional(posthogProvisioningMarker),
    posthogRemoteDirtyCount: v.optional(v.number()),
    posthogUncertainStreams: v.optional(
      v.object({
        logs: v.optional(v.boolean()),
        logsRev: v.optional(v.string()),
        errors: v.optional(v.boolean()),
        errorsRev: v.optional(v.string()),
        logsTokens: v.optional(v.array(sealed)),
        errorsTokens: v.optional(v.array(sealed)),
      }),
    ),
    notificationPlatforms: v.optional(v.array(platform)),
  })
    .index("by_appId", ["appId"])
    .index("by_appleStore_externalId", ["appleStore.externalId"])
    .index("by_appleStore_webhookToken", ["appleStore.webhookToken"])
    .index("by_appleStore_emailToken", ["appleStore.emailToken"])
    .index("by_playStore_emailToken", ["playStore.emailToken"]),

  connectionFlows: defineTable({
    userId: v.id("users"),
    provider: oauthProvider,
    state: connectionFlowState,
  })
    .index("by_stateHash", ["state.stateHash"])
    .index("by_userId_and_provider_and_state", ["userId", "provider", "state.kind"])
    .index("by_state_expiresAt", ["state.kind", "state.expiresAt"]),

  appSecrets: defineTable({
    appId: v.id("apps"),
    name: v.string(),
    value: sealed,
    target: secretTarget,
  }).index("by_appId_and_name", ["appId", "name"]),

  previews: defineTable({
    appId: v.id("apps"),
    slug: v.string(),
    branch: v.string(),
    hostname: v.string(),
    state: previewState,
  })
    .index("by_appId_and_slug", ["appId", "slug"])
    .index("by_appId_and_state", ["appId", "state.kind"])
    .index("by_appId_and_branch", ["appId", "branch"])
    .index("by_hostname", ["hostname"])
    .index("by_siteUrl", ["state.siteUrl"])
    .index("by_state_archiveAt", ["state.kind", "state.archiveAt"])
    .index("by_state_pauseRetryAt", ["state.kind", "state.pauseRetryAt"]),

  previewClosures: defineTable({
    appId: v.id("apps"),
    branch: v.string(),
    closedAt: v.number(),
    reopenedAt: v.optional(v.number()),
  }).index("by_appId_and_branch", ["appId", "branch"]),

  deployments: defineTable({
    appId: v.id("apps"),
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- production deployments have no preview row in any state
    previewId: v.optional(v.id("previews")),
    platform,
    commitSha: v.string(),
    type: deploymentType,
    state: deploymentState,
  })
    .index("by_commit", ["appId", "previewId", "commitSha", "platform", "type"])
    .index("by_target", ["appId", "previewId", "platform", "state.runId"])
    .index("by_target_and_status", [
      "appId",
      "previewId",
      "platform",
      "type",
      "state.kind",
      "state.runId",
    ])
    .index("by_state_staleAt", ["state.kind", "state.staleAt"]),

  domains: defineTable({
    userId: v.id("users"),
    appId: v.id("apps"),
    hostname: v.string(),
    apexDomain: v.string(),
    isApex: v.boolean(),
    deploymentName: v.string(),
    state: domainState,
  })
    .index("by_appId_and_hostname", ["appId", "hostname"])
    .index("by_hostname", ["hostname"])
    .index("by_userId", ["userId"])
    .index("by_state_nextCheckAt", ["state.kind", "state.nextCheckAt"]),

  pushReceipts: defineTable({
    appId: v.id("apps"),
    deliveryId: v.string(),
    attempt: v.number(),
    digest: v.string(),
    result: v.optional(pushResult),
  }).index("by_delivery", ["appId", "deliveryId", "attempt"]),

  feedbackReceipts: defineTable({
    issuer: v.string(),
    key: v.string(),
    digest: v.string(),
    result: v.optional(
      v.object({
        aiProcessed: v.boolean(),
        issueNumber: v.number(),
        issueUrl: v.string(),
        deduplicated: v.boolean(),
      }),
    ),
  }).index("by_issuer_key", ["issuer", "key"]),

  notificationProviders: defineTable({
    userId: v.id("users"),
    appId: v.id("apps"),
    provider: pushProvider,
    state: notificationProviderState,
  })
    .index("by_app_and_provider", ["appId", "provider"])
    .index("by_user_and_state", ["userId", "state.kind"])
    .index("by_state_deadlineAt", ["state.kind", "state.deadlineAt"])
    .index("by_state_nextRetryAt", ["state.kind", "state.nextRetryAt"]),

  usageEvents: defineTable({
    userId: v.id("users"),
    requestId: v.string(),
    kind: v.union(v.literal("ai"), v.literal("compute")),
    costNanos: v.number(),
    model: v.string(),
    actionName: v.optional(v.string()),
    purpose: v.optional(v.string()),
    threadId: v.optional(v.string()),
    appId: v.optional(v.string()),
    tokens: v.optional(v.number()),
    finishedAt: v.number(),
  })
    .index("by_userId_and_finishedAt", ["userId", "finishedAt"])
    .index("by_requestId", ["requestId"])
    .index("by_finishedAt", ["finishedAt"]),

  publishStores: defineTable({
    appId: v.id("apps"),
    store: publishStoreKind,
    state: publishStoreState,
    updatedAt: v.number(),
  }).index("by_app_store", ["appId", "store"]),

  playEditLocks: defineTable({
    lockKey: v.string(),
    holder: v.string(),
    expiresAt: v.number(),
  }).index("by_lockKey", ["lockKey"]),

  publishDrafts: defineTable({
    appId: v.id("apps"),
    store: publishStoreKind,
    changes: v.array(publishChangeOp),
    state: publishDraftState,
    updatedAt: v.number(),
  })
    .index("by_app_store", ["appId", "store"])
    .index("by_state_deadlineAt", ["state.kind", "state.deadlineAt"]),

  publishSubmissions: defineTable({
    appId: v.id("apps"),
    store: publishStoreKind,
    subjectType: publishSubjectType,
    targetKey: v.string(),
    label: v.string(),
    state: publishSubmissionState,
    updatedAt: v.number(),
  })
    .index("by_app_store_target", ["appId", "store", "targetKey"])
    .index("by_state_pollAt", ["state.kind", "state.pollAt"]),

  publishEvents: defineTable({
    appId: v.id("apps"),
    store: publishStoreKind,
    draftId: v.optional(v.id("publishDrafts")),
    submissionId: v.optional(v.id("publishSubmissions")),
    externalEventId: v.optional(v.string()),
    kind: publishEventKind,
    status: v.optional(v.string()),
    title: v.string(),
    body: v.optional(v.string()),
    source: publishEventSource,
    createdAt: v.number(),
  })
    .index("by_app_time", ["appId", "createdAt"])
    .index("by_app_store_time", ["appId", "store", "createdAt"])
    .index("by_submission_time", ["submissionId", "createdAt"])
    .index("by_app_externalEventId", ["appId", "externalEventId"]),
});
