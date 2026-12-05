import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { activeTurn, sandboxSession } from "./agent/validators";
import { appleAccount, appleFlow, convexAccount, flow, githubAccount } from "./connections/validators";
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
    sandboxSession: v.optional(sandboxSession),
  })
    .index("by_sandboxSession_tokenHash", ["sandboxSession.tokenHash"])
    .index("by_agentTurn_tokenHash", ["agentTurn.tokenHash"]),

  agentWorkspaces: defineTable({
    userId: v.id("users"),
    threadId: v.string(),
    label: v.string(),
    activeTurn: v.optional(activeTurn),
    sandboxSession: v.optional(sandboxSession),
  })
    .index("by_userId_and_threadId", ["userId", "threadId"])
    .index("by_userId_and_activeTurn_messageId", ["userId", "activeTurn.messageId"])
    .index("by_userId_and_activeTurn_appSlug", ["userId", "activeTurn.appSlug"])
    .index("by_sandboxSession_tokenHash", ["sandboxSession.tokenHash"]),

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

  appleUploads: defineTable({
    appId: v.id("apps"),
    buildNumber: v.number(),
    version: v.string(),
    commitSha: v.string(),
    assetDigest: v.string(),
    started: v.optional(v.literal(true)),
  }).index("by_appId_and_buildNumber", ["appId", "buildNumber"]),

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
    apple: v.optional(appleAccount),
    appleFlow: v.optional(appleFlow),
    githubFlow: v.optional(flow),
    convexFlow: v.optional(flow),
  })
    .index("by_userId", ["userId"])
    .index("by_github_state", ["githubFlow.stateHash"])
    .index("by_convex_state", ["convexFlow.stateHash"])
    .index("by_apple_state", ["appleFlow.stateHash"]),
});
