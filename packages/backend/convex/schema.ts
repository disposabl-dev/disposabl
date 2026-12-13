import { authTables } from "@disposabl/kit/server/auth/schema";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const platform = v.union(v.literal("web"), v.literal("android"), v.literal("ios"), v.literal("macos"));

export const provider = v.union(v.literal("github"), v.literal("convex"));
export const github = v.object({
  owner: v.string(),
  installationId: v.string(),
  member: v.object({ id: v.number(), login: v.string() }),
});
export const convex = v.object({ teamId: v.number(), sealedAccessToken: v.string() });

export const appResources = {
  slug: v.string(),
  githubOwner: v.string(),
  githubInstallationId: v.string(),
  githubRepositoryId: v.number(),
  convexTeamId: v.number(),
  convexProjectId: v.number(),
};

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
    name: v.string(),
    platforms: v.array(platform),
    ...appResources,
    provisioning: v.object({
      status: v.union(v.literal("pending"), v.literal("running"), v.literal("ready"), v.literal("failed")),
      updatedAt: v.number(),
      error: v.optional(v.string()),
    }),
  })
    .index("by_userId", ["userId"])
    .index("by_githubOwner_and_slug", ["githubOwner", "slug"]),
});
