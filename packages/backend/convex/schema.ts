import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Ground-up schema, built one piece at a time (see
// docs/backend-schema.md). So far: users + provider connections and
// their resumable handshake flows. Apps/previews follow later.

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

export default defineSchema({
  // @convex-dev/auth account rows (convex/users.ts createUser).
  users: defineTable({}),

  // One record per user holding every connected provider. A provider
  // is connected when its field is present; disconnect clears the
  // field. Secrets are sealed at rest (AES-GCM, see functions step);
  // GitHub stores no secret — only the App installation reference.
  // Apple's macOS signing identity is an optional sub-connection of
  // the Apple connection because it belongs to the same issuer but
  // expires independently.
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

  // Pending/resumable connection handshakes, kept separate from the
  // durable connections above. Starting a connect creates a flow;
  // the user can stop midway (close the tab, pause between Apple's
  // credentials and macOS stages, defer choosing a GitHub
  // installation) and resume by returning with the same state until
  // `expiresAt`. Finishing consumes the flow and writes the
  // connection; abandoned flows expire and are swept.
  connectionFlows: defineTable({
    userId: v.id("users"),
    provider,
    // Hash of the random state carried by the connect link/callback;
    // the plaintext state itself is never stored.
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
});
