import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const provider = v.union(
  v.literal("github"),
  v.literal("convex"),
  v.literal("apple"),
  v.literal("play"),
);

const githubAccount = v.object({
  owner: v.string(),
  installationId: v.string(),
});

// App-store review state for a published platform link (apps.live).
const storeStatus = v.union(
  v.literal("reviewing"),
  v.literal("action_required"),
  v.literal("approved"),
  v.literal("rejected"),
);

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

export default defineSchema({
  users: defineTable({}),
  connections: defineTable({
    userId: v.id("users"),
    github: v.optional(githubAccount),
    convex: v.optional(
      v.object({
        teamId: v.number(),
        sealedAccessToken: v.string(),
      }),
    ),
    apple: v.optional(
      v.object({
        issuerId: v.string(),
        sealedCredentials: v.string(),
        macos: v.optional(
          v.object({
            sealedIdentity: v.string(),
            expiresAt: v.number(),
          }),
        ),
      }),
    ),
    play: v.optional(
      v.object({
        clientEmail: v.string(),
        sealedCredentials: v.string(),
      }),
    ),
  }).index("by_userId", ["userId"]),

  connectionFlows: defineTable({
    userId: v.id("users"),
    provider,
    stateHash: v.string(),
    expiresAt: v.number(),
    consumed: v.optional(v.literal(true)),
    // PKCE verifier for the GitHub/Convex OAuth redirect flows.
    verifier: v.optional(v.string()),
    // GitHub: installations offered for the user to choose between.
    githubCandidates: v.optional(v.array(githubAccount)),
    // Apple: which stage of the two-stage setup this flow is for.
    appleStage: v.optional(
      v.union(v.literal("credentials"), v.literal("macos")),
    ),
    // Apple macOS stage: the CSR handed to the user plus the sealed
    // private key needed to accept the issued certificate on resume.
    macosRequest: v.optional(
      v.object({ csr: v.string(), sealedKey: v.string() }),
    ),
  })
    .index("by_stateHash", ["stateHash"])
    .index("by_userId_and_provider", ["userId", "provider"])
    .index("by_expiresAt", ["expiresAt"]),

  apps: defineTable({
    userId: v.id("users"),
    slug: v.string(),
    name: v.string(),
    icon: v.optional(v.string()),
    // Linkage to the app's GitHub repo + Convex project. Optional
    // until linked (apps.create takes only name); a
    // githubRepositoryId must be set before OIDC deploy reports
    // can resolve this app.
    githubOwner: v.optional(v.string()),
    githubRepoName: v.optional(v.string()),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.optional(v.number()),
    provisioning: v.optional(v.object({
      status: v.union(v.literal("pending"), v.literal("running"), v.literal("ready"), v.literal("failed")),
      updatedAt: v.number(),
      error: v.optional(v.string()),
      convexTeamId: v.optional(v.number()),
    })),
    agentThreadId: v.optional(v.string()),
    live: v.optional(v.object({
      web: v.string(),
      ios: v.optional(v.object({
        appStoreUrl: v.optional(v.string()),
        status: storeStatus,
      })),
      android: v.optional(v.object({
        playStoreUrl: v.optional(v.string()),
        status: storeStatus,
      })),
      macos: v.optional(v.string()),
      api: v.optional(v.string()),
      mcp: v.optional(v.string()),
      cli: v.optional(v.string()),
      sdk: v.optional(v.string()),
      claudePlugin: v.optional(v.object({
        claudeUrl: v.optional(v.string()),
        status: storeStatus,
      })),
      codexPlugin: v.optional(v.object({
        codexUrl: v.optional(v.string()),
        status: storeStatus,
      })),
    })),
  })
    .index("by_userId", ["userId"])
    .index("by_slug", ["slug"])
    .index("by_githubRepositoryId", ["githubRepositoryId"])
    .index("by_agentThreadId", ["agentThreadId"]),

  previews: defineTable({
    appId: v.id("apps"),
    previewSlug: v.string(),
    prNumber: v.number(),
    // Lifecycle of the preview as a shareable surface: created
    // "pending" (deploy reports still landing), then "published"
    // when shared, "archived" when retired. Reports never change it.
    status: v.union(
      v.literal("pending"),
      v.literal("published"),
      v.literal("archived"),
    ),
    proofs: v.optional(
      v.array(
        v.object({
          storageId: v.id("_storage")
        }),
      ),
    ),
  }).index("by_appId_and_previewSlug", ["appId", "previewSlug"]),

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
