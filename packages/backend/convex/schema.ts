import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Very clean minimal schema ported from disposabl-dev/disposabl
// (packages/backend/convex/schema.ts) — see docs/backend-schema.md for
// the full kept/dropped mapping. Identity and linkage only: apps are
// a GitHub repo + Convex project owned by a user, previews are PR
// builds of an app, connections are the user's provider accounts.
// Everything derivable or deferrable (deploy matrices, OAuth flow
// state, metadata sync, bookkeeping timestamps) is left out and can
// be added back additively when its feature lands. No functions yet.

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

// Latest CI-reported deploy result for one platform (web only for
// now; other platforms arrive as extra optional keys when their
// reporting lands — see docs/backend-schema.md).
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

const githubAccount = v.object({
  owner: v.string(),
  installationId: v.string(),
});
const convexAccount = v.object({
  teamId: v.number(),
  accessToken: v.string(),
});

export default defineSchema({
  // @convex-dev/auth account rows (convex/users.ts createUser).
  users: defineTable({}),

  // One user-created app: a GitHub repo + a Convex project provisioned
  // for it, optionally linked to the chat thread that built it.
  // `githubRepositoryId` is the CI join key (GitHub OIDC reports carry
  // repository_id); publish channels (`prod`/`live`) are deferred.
  apps: defineTable({
    userId: v.id("users"),
    slug: v.string(),
    name: v.string(),
    githubOwner: v.string(),
    githubRepoName: v.string(),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.number(),
    agentThreadId: v.optional(v.string()),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"])
    .index("by_agentThreadId", ["agentThreadId"]),

  // One PR preview of an app. Keyed by appSlug (string) rather than
  // app id, matching disposabl: preview deploys report in with only
  // the app/repo identity from CI claims. PR URL and public origin
  // are derivable (repo + PR number, appOrigin(appSlug)) at read time.
  previews: defineTable({
    appSlug: v.string(),
    previewName: v.string(),
    previewSlug: v.string(),
    githubPullRequest: v.optional(v.number()),
    status: v.optional(
      v.union(
        v.literal("open"),
        v.literal("published"),
        v.literal("closed"),
      ),
    ),
    platforms: v.object({ web: optionalResult }),
  })
    .index("by_appSlug", ["appSlug"])
    .index("by_githubPullRequest_and_appSlug", [
      "githubPullRequest",
      "appSlug",
    ])
    .index("by_previewSlug", ["previewSlug"]),

  // Per-user provider connections (one row per user). Tokens are
  // stored server-side only and never returned to clients. OAuth
  // flow state (`githubFlow`/`convexFlow`) arrives with the
  // connections functions step.
  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(githubAccount),
    convex: v.optional(convexAccount),
  }).index("by_userId", ["userId"]),
});
