import { vWorkflowId } from "@convex-dev/workflow";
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

  // Only active turns need a handle for cancellation. Agent owns the message history.
  agentRuns: defineTable({
    threadId: v.string(),
    order: v.number(),
    workflowId: vWorkflowId,
  }).index("by_threadId_and_order", ["threadId", "order"]),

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
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"]),

  previews: defineTable({
    appId: v.id("apps"),
    branchId: v.optional(v.string()),
    previewSlug: v.string(),
    status: v.union(v.literal("pending"), v.literal("published"), v.literal("archived")),
    proofs: v.optional(v.array(v.object({ storageId: v.id("_storage") }))),
  }).index("by_appId_and_previewSlug", ["appId", "previewSlug"]),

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
