import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Minimal backend schema ported from disposabl-dev/disposabl
// (packages/backend/convex/schema.ts) — see docs/backend-schema.md for
// what was kept, dropped, and left open. Only the three core tables
// (apps, previews, connections) plus the existing users table are
// ported in this first step; no functions yet.

const releaseStatus = v.union(
  v.literal("building"),
  v.literal("updating"),
  v.literal("done"),
  v.literal("error"),
);
const releaseMode = v.union(v.literal("build"), v.literal("update"));
const releaseRun = v.object({
  id: v.number(),
  number: v.number(),
  attempt: v.number(),
});

const optionalResult = v.optional(
  v.object({
    url: v.optional(v.string()),
    artifactUrl: v.optional(v.string()),
    buildNumber: v.optional(v.number()),
    packageId: v.optional(v.string()),
    status: v.union(v.literal("pending"), releaseStatus),
    mode: v.optional(releaseMode),
    commitSha: v.optional(v.string()),
    run: v.optional(releaseRun),
    updatedAt: v.optional(v.number()),
  }),
);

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
  previewPlatforms.extend({ cli: optionalResult, sdk: optionalResult }),
);

const githubAccount = v.object({
  owner: v.string(),
  installationId: v.string(),
});
const convexAccount = v.object({
  teamId: v.number(),
  accessToken: v.string(),
});
const flow = v.object({
  stateHash: v.string(),
  expiresAt: v.number(),
  verifier: v.optional(v.string()),
  githubAccounts: v.optional(v.array(githubAccount)),
});

export default defineSchema({
  // @convex-dev/auth account rows (convex/users.ts createUser).
  users: defineTable({}),

  // One user-created app: a GitHub repo + a Convex project provisioned
  // for it. `prod`/`live` hold the latest reported deploy result per
  // platform (written by GitHub Actions via the deployments HTTP
  // endpoints, still to port), or null before the first report.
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
    agentThreadId: v.optional(v.string()),
    lastPromptAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"])
    .index("by_agentThreadId", ["agentThreadId"]),

  // One PR preview of an app. Keyed by appSlug (string) rather than
  // app id, matching disposabl: preview deploys report in with only
  // the app/repo identity from CI claims.
  previews: defineTable({
    appSlug: v.string(),
    previewName: v.string(),
    previewSlug: v.string(),
    githubPullRequest: v.optional(v.number()),
    githubPrUrl: v.optional(v.string()),
    publicOrigin: v.optional(v.string()),
    title: v.optional(v.string()),
    summary: v.optional(v.string()),
    verificationMedia: v.optional(
      v.array(
        v.object({
          kind: v.union(v.literal("video"), v.literal("image")),
          url: v.string(),
          storageId: v.optional(v.id("_storage")),
          caption: v.optional(v.string()),
        }),
      ),
    ),
    metadataSyncedAt: v.optional(v.number()),
    status: v.optional(
      v.union(
        v.literal("open"),
        v.literal("published"),
        v.literal("closed"),
      ),
    ),
    autoPublished: v.optional(v.boolean()),
    statusUpdatedAt: v.optional(v.number()),
    refreshedAt: v.optional(v.number()),
    platforms: previewPlatforms,
  })
    .index("by_appSlug", ["appSlug"])
    .index("by_githubPullRequest_and_appSlug", [
      "githubPullRequest",
      "appSlug",
    ])
    .index("by_previewSlug", ["previewSlug"]),

  // Per-user provider connections (one row per user). `githubFlow` /
  // `convexFlow` hold in-flight OAuth state; tokens are stored
  // server-side only and never returned to clients.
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
