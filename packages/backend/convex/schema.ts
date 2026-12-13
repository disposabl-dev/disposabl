import { authTables } from "@disposabl/kit/server/auth/schema";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const platform = v.union(v.literal("web"), v.literal("android"), v.literal("ios"), v.literal("macos"));
export const feature = v.literal("authentication");

export const provider = v.union(v.literal("github"), v.literal("convex"));
export const github = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.object({ id: v.number(), login: v.string() }),
});
export const convex = v.object({ teamId: v.number(), sealedAccessToken: v.string() });

export default defineSchema({
  ...authTables,

  // One row per user. GitHub installation tokens are minted only when needed.
  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(github),
    convex: v.optional(convex),
  }).index("by_userId", ["userId"]),

  // A new handshake supersedes the previous one for this user and provider.
  // Only the digest is persisted. Completing or expiring a flow deletes it.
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
    slug: v.string(),
    name: v.string(),
    platforms: v.array(platform),
    features: v.array(feature),
    // Pin the selected targets before scheduling any provider work.
    githubOwner: v.string(),
    githubInstallationId: v.string(),
    convexTeamId: v.number(),
    githubRepoName: v.optional(v.string()),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.optional(v.number()),
    provisioning: v.object({
      status: v.union(v.literal("pending"), v.literal("running"), v.literal("ready"), v.literal("failed")),
      updatedAt: v.number(),
      error: v.optional(v.string()),
    }),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"]),
});
