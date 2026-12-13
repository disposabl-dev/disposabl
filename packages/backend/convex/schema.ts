import { authTables } from "@disposabl/kit/server/auth/schema";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const platform = v.union(
  v.literal("web"),
  v.literal("ios"),
  v.literal("android"),
  v.literal("macos"),
);

export const provider = v.union(v.literal("github"), v.literal("convex"));
export const github = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.object({ id: v.number(), login: v.string() }),
});
export const convex = v.object({ teamId: v.number(), sealedAccessToken: v.string() });

export default defineSchema({
  ...authTables,

  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(github),
    convex: v.optional(convex),
  }).index("by_userId", ["userId"]),

  // A pending attempt leaves the current connection intact until verification succeeds.
  connectionFlows: defineTable({
    userId: v.id("users"),
    provider,
    stateHash: v.string(),
    expiresAt: v.number(),
  })
    .index("by_stateHash", ["stateHash"])
    .index("by_userId_and_provider", ["userId", "provider"]),

  apps: defineTable({
    userId: v.id("users"),
    name: v.string(),
    slug: v.string(),
    platforms: v.array(platform),
    features: v.array(v.union(v.literal("authentication"), v.literal("billing"))),

    // Keep the original targets even if the user connects different accounts later.
    githubOwner: v.string(),
    githubInstallationId: v.string(),
    convexTeamId: v.number(),
    githubRepoName: v.optional(v.string()),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.optional(v.number()),
    provisioning: v.object({
      status: v.union(
        v.literal("pending"),
        v.literal("running"),
        v.literal("ready"),
        v.literal("failed"),
      ),
      updatedAt: v.number(),
      error: v.optional(v.string()),
    }),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"]),

  // PR previews are keyed by number. Production builds omit prNumber.
  deployments: defineTable({
    appId: v.id("apps"),
    prNumber: v.optional(v.number()),
    platform,
    commitSha: v.string(),
    status: v.union(v.literal("building"), v.literal("success"), v.literal("failed")),
    url: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_appId_and_prNumber_and_platform", ["appId", "prNumber", "platform"]),
});
