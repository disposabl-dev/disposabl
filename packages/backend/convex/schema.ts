import { defineSchema, defineTable } from "convex/server";
import { vWorkflowId } from "@convex-dev/workflow";
import { v } from "convex/values";

const githubAccount = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.optional(v.object({ id: v.number(), login: v.string() })),
});

export const deploymentPlatforms = [
  "web", "ios", "android", "macos", "api", "mcp", "cli", "sdk",
  "claude-plugin", "codex-plugin",
] as const;
export const deploymentStatuses = ["building", "success", "error", "failed"] as const;
export const deploymentTypes = ["ota", "native"] as const;

export const deploymentFields = {
  platform: v.union(...deploymentPlatforms.map((value) => v.literal(value))),
  commitSha: v.string(),
  status: v.union(...deploymentStatuses.map((value) => v.literal(value))),
  url: v.optional(v.string()),
  type: v.optional(v.union(...deploymentTypes.map((value) => v.literal(value)))),
};

export const reportOrder = v.object({
  workflow: v.string(),
  run: v.number(),
  attempt: v.number(),
  issuedAt: v.number(),
});

export const storeStage = v.union(
  v.literal("setup"), v.literal("ready"), v.literal("processing"), v.literal("testing"),
  v.literal("review"), v.literal("changes"), v.literal("live"),
);

export default defineSchema({
  users: defineTable({}),
  // The Agent component owns the thread. Only app conversations have a link.
  appChats: defineTable({
    appId: v.id("apps"),
    threadId: v.string(),
  })
    .index("by_appId", ["appId"])
    .index("by_threadId", ["threadId"]),

  // One transient row per busy agent. Messages and history stay in the Agent component.
  agentRuns: defineTable({
    agentId: v.string(),
    workflowId: vWorkflowId,
    promptMessageId: v.string(),
    order: v.optional(v.number()),
    pending: v.optional(v.object({ promptMessageId: v.string(), order: v.number() })),
  }).index("by_agentId", ["agentId"]),

  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(githubAccount),
    convex: v.optional(
      v.object({
        teamId: v.number(),
        sealedAccessToken: v.string(),
      }),
    ),
  }).index("by_userId", ["userId"]),

  fileObjects: defineTable({
    userId: v.id("users"),
    key: v.string(),
    filename: v.string(),
    mediaType: v.string(),
  }).index("by_key", ["key"]),

  apps: defineTable({
    userId: v.id("users"),
    slug: v.string(),
    name: v.string(),
    platforms: v.optional(v.array(v.string())),
    features: v.optional(v.array(v.string())),
    manualStoreStatus: v.optional(v.object({ ios: v.optional(storeStage), android: v.optional(storeStage) })),
    githubOwner: v.optional(v.string()),
    githubRepoName: v.optional(v.string()),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.optional(v.number()),
    provisioning: v.optional(v.object({
      status: v.union(v.literal("pending"), v.literal("running"), v.literal("ready"), v.literal("failed"),
        v.literal("deleting"), v.literal("deleteFailed")),
      updatedAt: v.number(),
      error: v.optional(v.string()),
      convexTeamId: v.optional(v.number()),
      githubInstallationId: v.optional(v.string()),
      providersStarted: v.optional(v.boolean()),
    })),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"]),

  previews: defineTable({
    appId: v.id("apps"),
    previewSlug: v.string(),
    prNumber: v.optional(v.number()),
    status: v.union(
      v.literal("pending"),
      v.literal("published"),
      v.literal("archived"),
    ),
  })
    .index("by_appId_and_previewSlug", ["appId", "previewSlug"])
    .index("by_appId_and_prNumber", ["appId", "prNumber"]),

  deployments: defineTable({
    appId: v.id("apps"),
    previewId: v.optional(v.id("previews")),
    environment: v.union(v.literal("preview"), v.literal("production")),
    ...deploymentFields,
    reportOrder: v.optional(reportOrder),
    updatedAt: v.number(),
  })
    .index("by_appId_and_environment_and_platform", [
      "appId",
      "environment",
      "platform",
    ])
    .index("by_previewId_and_platform", ["previewId", "platform"]),
});
