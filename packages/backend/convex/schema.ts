import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { activeTurn } from "./agent/validators";
import { convexAccount, flow, githubAccount } from "./connections/validators";
import { releaseMode, releaseRun, releaseStatus } from "./deployments/validation";

const platformResult = v.object({
  url: v.optional(v.string()),
  artifactUrl: v.optional(v.string()),
  buildNumber: v.optional(v.number()),
  packageId: v.optional(v.string()),
  status: v.union(v.literal("pending"), releaseStatus),
  mode: v.optional(releaseMode),
  commitSha: v.optional(v.string()),
  run: v.optional(releaseRun),
  updatedAt: v.optional(v.number()),
});

const optionalResult = v.optional(platformResult);
const previewPlatforms = v.object({
  web: optionalResult,
  api: optionalResult,
  mcp: optionalResult,
  android: optionalResult,
  ios: optionalResult,
  macos: optionalResult,
  linux: optionalResult,
  windows: optionalResult,
  claudePlugin: optionalResult,
  codexPlugin: optionalResult,
});

const appPlatforms = v.union(
  v.null(),
  previewPlatforms.extend({
    cli: optionalResult,
    sdk: optionalResult,
  }),
);

export default defineSchema({
  users: defineTable({
    name: v.optional(v.string()),
    agentTurn: v.optional(activeTurn),
    sandboxSession: v.optional(v.object({ tokenHash: v.string(), expiresAt: v.number(), messageId: v.string() })),
  })
    .index("by_sandboxSession_tokenHash", ["sandboxSession.tokenHash"])
    .index("by_agentTurn_tokenHash", ["agentTurn.tokenHash"]),

  apps: defineTable({
    userId: v.id("users"),
    slug: v.string(),
    name: v.string(),
    githubOwner: v.string(),
    githubRepoName: v.string(),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.number(),
    convexSiteUrl: v.optional(v.string()),
    prod: appPlatforms,
    live: appPlatforms,
    publishKeyId: v.optional(v.string()),
    agentThreadId: v.optional(v.string()),
    lastPromptAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"])
    .index("by_publishKeyId", ["publishKeyId"])
    .index("by_agentThreadId", ["agentThreadId"]),

  turnTimings: defineTable({
    threadId: v.string(),
    assistantMessageId: v.string(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_threadId", ["threadId"])
    .index("by_assistantMessageId", ["assistantMessageId"]),

  previews: defineTable({
    appSlug: v.string(),
    previewName: v.string(),
    previewSlug: v.string(),
    platforms: previewPlatforms,
  })
    .index("by_appSlug", ["appSlug"])
    .index("by_previewSlug", ["previewSlug"]),

  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(githubAccount),
    convex: v.optional(convexAccount),
    githubFlow: v.optional(flow),
    convexFlow: v.optional(flow),
  })
    .index("by_userId", ["userId"])
    .index("by_github_state", ["githubFlow.stateHash"])
    .index("by_convex_state", ["convexFlow.stateHash"]),
});
