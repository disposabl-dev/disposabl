import { authTables } from "@disposabl/kit/server/auth/schema";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const platform = v.union(
  v.literal("web"),
  v.literal("android"),
  v.literal("ios"),
  v.literal("macos"),
  v.literal("api"),
  v.literal("mcp"),
  v.literal("cli"),
  v.literal("sdk"),
  v.literal("claude-plugin"),
  v.literal("codex-plugin"),
);

export const deploymentStatuses = v.object({
  status: v.union(
    v.literal("pending"),
    v.literal("building"),
    v.literal("success"),
    v.literal("error"),
    v.literal("skipped"),
    v.literal("failed"),
  ),
});

export const deploymentTypes = v.object({
  type: v.union(v.literal("ota"), v.literal("native")),
});

export const provider = v.union(
  v.literal("github"),
  v.literal("convex"),
  v.literal("apple"),
  v.literal("play"),
);

export const github = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.object({ id: v.number(), login: v.string() }),
  sealedUserToken: v.optional(v.string()),
  sealedRefreshToken: v.optional(v.string()),
});
export const convex = v.object({
  teamId: v.number(),
  teamSlug: v.string(),
  sealedAccessToken: v.string(),
});
export const apple = v.object({
  issuerId: v.string(),
  sealedCredentials: v.string(),
  macos: v.optional(v.object({ sealedIdentity: v.string(), expiresAt: v.number() })),
});
export const play = v.object({ clientEmail: v.string(), sealedCredentials: v.string() });

const flow = {
  userId: v.id("users"),
  stateHash: v.string(),
  expiresAt: v.number(),
};

export default defineSchema({
  ...authTables,

  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(github),
    convex: v.optional(convex),
    apple: v.optional(apple),
    play: v.optional(play),
  }).index("by_userId", ["userId"]),

  // A pending attempt leaves the current connection intact until verification succeeds.
  connectionFlows: defineTable(
    v.union(
      v.object({ ...flow, provider }),
      v.object({ ...flow, provider: v.literal("apple"), appleStage: v.literal("credentials") }),
      v.object({
        ...flow,
        provider: v.literal("apple"),
        appleStage: v.literal("macos"),
        macosRequest: v.object({ csr: v.string(), sealedKey: v.string() }),
      }),
    ),
  )
    .index("by_stateHash", ["stateHash"])
    .index("by_userId_and_provider", ["userId", "provider"]),

  agentThreads: defineTable({
    userId: v.id("users"),
    threadId: v.string(),
    // Single active workflow per user so concurrent messages steer instead of racing.
    activeWorkflowId: v.optional(v.string()),
    activeOrder: v.optional(v.number()),
    stoppedThroughOrder: v.optional(v.number()),
    // Legacy optional fields kept for backward compatibility with existing rows.
    summary: v.optional(v.string()),
    compactedThroughOrder: v.optional(v.number()),
    compactedAtOrder: v.optional(v.number()),
    compactTokenLimit: v.optional(v.number()),
    idleCompactTokenLimit: v.optional(v.number()),
    idleCompactDelayMs: v.optional(v.number()),
    idleCompactJobId: v.optional(v.id("_scheduled_functions")),
    lastCompactionInputTokens: v.optional(v.number()),
    lastCompactionCachedInputTokens: v.optional(v.number()),
    compactionCount: v.optional(v.number()),
    // Latest and cumulative provider-reported usage and prompt cache metrics.
    lastInputTokens: v.optional(v.number()),
    lastCachedInputTokens: v.optional(v.number()),
    lastOutputTokens: v.optional(v.number()),
    lastCostUsd: v.optional(v.number()),
    totalInputTokens: v.optional(v.number()),
    totalCachedInputTokens: v.optional(v.number()),
    totalOutputTokens: v.optional(v.number()),
    totalCostUsd: v.optional(v.number()),
  }).index("by_userId", ["userId"]),

  // Durable libfx session state (checkpoint + fenced journal head) per chat thread.
  fxSessions: defineTable({
    userId: v.id("users"),
    threadId: v.string(),
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.optional(v.string()),
    checkpointStorageId: v.optional(v.id("_storage")),
  }).index("by_threadId", ["threadId"]),

  // Append-only opaque libfx journal entries for crash/yield resume and compaction.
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
    platforms: v.array(platform),
    features: v.optional(v.array(v.literal("authentication"))),

    githubOwner: v.string(),
    githubInstallationId: v.optional(v.string()),
    githubRepoName: v.string(),
    githubRepositoryId: v.number(),
    convexProjectId: v.number(),
    convexSiteUrl: v.optional(v.string()),
    feedbackKeyHash: v.optional(v.string()),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"])
    .index("by_feedbackKeyHash", ["feedbackKeyHash"]),

  previews: defineTable({
    appId: v.id("apps"),
    branchId: v.optional(v.string()),
    previewSlug: v.string(),
    hostname: v.optional(v.string()),
    status: v.union(v.literal("pending"), v.literal("published"), v.literal("archived")),
    proofs: v.optional(v.array(v.object({ storageId: v.id("_storage") }))),
  })
    .index("by_appId_and_previewSlug", ["appId", "previewSlug"])
    .index("by_hostname", ["hostname"]),

  deployments: defineTable({
    appId: v.id("apps"),
    previewId: v.optional(v.id("previews")),
    environment: v.union(v.literal("preview"), v.literal("production")),
    platform,
    commitSha: v.string(),
    // Order different runs independently of late job completions.
    runCreatedAt: v.optional(v.number()),
    runId: v.optional(v.number()),
    ...deploymentStatuses.fields,
    ...deploymentTypes.fields,
    artifacts: v.optional(
      v.array(v.object({ fileId: v.string(), name: v.string(), url: v.optional(v.string()) })),
    ),
    errorMessage: v.optional(v.string()),
    url: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_commit", ["appId", "previewId", "commitSha", "platform", "type"])
    .index("by_target", [
      "appId",
      "environment",
      "previewId",
      "platform",
      "runCreatedAt",
      "runId",
      "updatedAt",
    ])
    .index("by_target_and_type_and_status", [
      "appId",
      "environment",
      "previewId",
      "platform",
      "type",
      "status",
      "runCreatedAt",
      "runId",
      "updatedAt",
    ]),
});
